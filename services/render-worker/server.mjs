import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  access,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn, spawnSync } from "node:child_process";

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function authorized(request, expectedToken) {
  const header = request.headers.authorization ?? "";
  const actual = header.startsWith("Bearer ") ? header.slice(7) : "";
  const expected = Buffer.from(expectedToken);
  const received = Buffer.from(actual);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 1_000_000) throw new Error("Request body is too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function callback(job, url, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${job.callbackToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`ClipPilot rejected a renderer callback (${response.status}).`);
  }
}

function extensionFor(response, fallback) {
  const filename = response.headers.get("x-clippilot-filename") ?? fallback;
  const extension = extname(filename).toLowerCase();
  return /^[.][a-z0-9]{1,8}$/.test(extension) ? extension : extname(fallback);
}

async function safeCleanup(baseDirectory, targetDirectory) {
  const base = await realpath(baseDirectory);
  const target = resolve(targetDirectory);
  const prefix = `${base}${process.platform === "win32" ? "\\" : "/"}`;
  if (!target.startsWith(prefix)) {
    throw new Error("Refusing to clean a path outside the render workspace.");
  }
  await rm(target, { recursive: true, force: true });
}

function cleanError(value) {
  return String(value || "Render or upload failed.")
    .replaceAll(/\x1b\[[0-9;]*m/g, "")
    .slice(-1000);
}

export function buildRendererArgs({
  sourcePath,
  planPath,
  captionsPath,
  outputDirectory,
  visibility,
  momentLimit,
  captionMode = "always",
}) {
  return [
    resolve("scripts/render-clips.mjs"),
    "--input",
    sourcePath,
    "--plan",
    planPath,
    "--output",
    outputDirectory,
    "--captions",
    captionMode,
    ...(captionsPath ? ["--source-captions", captionsPath] : []),
    "--upload-youtube",
    "--delete-after-upload",
    "--youtube-visibility",
    visibility,
    ...(momentLimit === 1 ? ["--moment", "0"] : []),
  ];
}

async function runRenderer(job, config, args) {
  let uploadingSent = false;
  let output = "";
  const child = spawn(process.execPath, args, {
    cwd: config.appRoot,
    env: {
      ...process.env,
      CLIPPILOT_AUTO_UPLOAD: "true",
      CLIPPILOT_DELETE_AFTER_UPLOAD: "true",
      YOUTUBE_VISIBILITY: config.visibility,
      FFMPEG_PATH: config.ffmpegPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const record = (chunk, stream) => {
    const text = String(chunk);
    output = `${output}${text}`.slice(-40_000);
    stream.write(text);
    if (!uploadingSent && text.includes("CLIPPILOT_UPLOAD_BEGIN:")) {
      uploadingSent = true;
      void callback(job, job.callbackEventsUrl, { status: "uploading" }).catch(
        () => undefined,
      );
    }
  };
  child.stdout.on("data", (chunk) => record(chunk, process.stdout));
  child.stderr.on("data", (chunk) => record(chunk, process.stderr));
  const exitCode = await new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("close", resolvePromise);
  });
  if (exitCode !== 0) throw new Error(cleanError(output));
}

async function processRender(job, config) {
  const jobDirectory = join(config.workRoot, job.jobId);
  const inputDirectory = join(jobDirectory, "input");
  const outputDirectory = join(jobDirectory, "output");
  await mkdir(inputDirectory, { recursive: true });
  await mkdir(outputDirectory, { recursive: true });
  try {
    await callback(job, job.callbackEventsUrl, { status: "rendering" });
    const planResponse = await fetch(job.planUrl, {
      headers: { authorization: `Bearer ${job.callbackToken}` },
    });
    if (!planResponse.ok) {
      throw new Error(`Could not fetch clip plan (${planResponse.status}).`);
    }
    const planPath = join(inputDirectory, "clip-plan.json");
    await writeFile(planPath, await planResponse.text(), "utf8");

    const mediaProbe = await fetch(job.mediaUrl, {
      headers: { authorization: `Bearer ${job.callbackToken}` },
    });
    if (!mediaProbe.ok || !mediaProbe.body) {
      throw new Error(`Could not fetch source media (${mediaProbe.status}).`);
    }
    const sourcePath = join(inputDirectory, `source${extensionFor(mediaProbe, ".mp4")}`);
    await pipeline(Readable.fromWeb(mediaProbe.body), createWriteStream(sourcePath));

    const captionsResponse = await fetch(job.captionsUrl, {
      headers: { authorization: `Bearer ${job.callbackToken}` },
    });
    let captionsPath = null;
    if (captionsResponse.ok && captionsResponse.body) {
      captionsPath = join(
        inputDirectory,
        `source-captions${extensionFor(captionsResponse, ".vtt")}`,
      );
      await pipeline(
        Readable.fromWeb(captionsResponse.body),
        createWriteStream(captionsPath),
      );
    } else if (captionsResponse.status !== 404) {
      throw new Error(`Could not fetch source captions (${captionsResponse.status}).`);
    }

    const args = buildRendererArgs({
      sourcePath,
      planPath,
      captionsPath,
      outputDirectory,
      visibility: config.visibility,
      momentLimit: config.momentLimit,
      captionMode: config.captionMode,
    });
    await runRenderer(job, config, args);
    const manifest = JSON.parse(
      await readFile(join(outputDirectory, "render-commands.json"), "utf8"),
    );
    const uploads = manifest
      .filter((entry) => entry.youtubeUpload)
      .map((entry) => ({
        videoUrl: entry.youtubeUpload.videoUrl ?? null,
        visibility: entry.youtubeUpload.visibility ?? config.visibility,
        localVideoDeleted: entry.localVideoDeleted === true,
        artifact: basename(entry.output ?? "clip.mp4"),
      }));
    if (uploads.length === 0) {
      throw new Error("Renderer finished without a confirmed YouTube upload.");
    }
    await callback(job, job.callbackCompleteUrl, {
      result: {
        uploads,
        count: uploads.length,
        visibility: config.visibility,
        renderedAt: Date.now(),
      },
    });
    await safeCleanup(config.workRoot, jobDirectory);
  } catch (error) {
    await callback(job, job.callbackEventsUrl, {
      status: "failed",
      error: cleanError(error instanceof Error ? error.message : error),
    }).catch(() => undefined);
    await safeCleanup(config.workRoot, inputDirectory).catch(() => undefined);
  }
}

function binaryReadiness(binary, args) {
  const result = spawnSync(binary, args, {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  return {
    ready: result.status === 0,
    version: result.status === 0 ? result.stdout.trim().split(/\r?\n/)[0] : null,
    error:
      result.status === 0
        ? null
        : result.error?.message || result.stderr?.trim() || `${binary} is unavailable.`,
  };
}

export function createRenderServer(config) {
  const activeJobs = new Set();
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") {
        const ffmpeg = binaryReadiness(config.ffmpegPath, ["-version"]);
        const rendererReady = await access(config.renderScript)
          .then(() => true)
          .catch(() => false);
        const ready = ffmpeg.ready && rendererReady;
        return sendJson(response, ready ? 200 : 503, {
          service: "clippilot-render-worker",
          ready,
          ffmpeg,
          rendererReady,
          activeJobs: activeJobs.size,
          visibility: config.visibility,
          momentLimit: config.momentLimit,
          captionMode: config.captionMode,
        });
      }
      if (request.method !== "POST" || url.pathname !== "/jobs") {
        return sendJson(response, 404, { error: "Not found." });
      }
      if (!authorized(request, config.serviceToken)) {
        return sendJson(response, 401, { error: "Invalid service token." });
      }
      if (activeJobs.size >= config.maxConcurrent) {
        return sendJson(response, 429, {
          error: "The renderer has reached its concurrency limit.",
        });
      }
      const body = await readJson(request);
      const job = {
        jobId: String(body.jobId ?? ""),
        planUrl: new URL(String(body.planUrl)).toString(),
        mediaUrl: new URL(String(body.mediaUrl)).toString(),
        captionsUrl: new URL(String(body.captionsUrl)).toString(),
        callbackEventsUrl: new URL(String(body.callbackEventsUrl)).toString(),
        callbackCompleteUrl: new URL(String(body.callbackCompleteUrl)).toString(),
        callbackToken: String(body.callbackToken ?? ""),
      };
      if (!/^[a-f0-9-]{20,50}$/i.test(job.jobId) || !job.callbackToken) {
        return sendJson(response, 400, { error: "Invalid job payload." });
      }
      activeJobs.add(job.jobId);
      void processRender(job, config).finally(() => activeJobs.delete(job.jobId));
      return sendJson(response, 202, { accepted: true, jobId: job.jobId });
    } catch (error) {
      return sendJson(response, 400, {
        error: error instanceof Error ? error.message : "Invalid request.",
      });
    }
  });
}

function loadConfig() {
  const appRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  return {
    appRoot,
    renderScript: join(appRoot, "scripts", "render-clips.mjs"),
    ffmpegPath: process.env.FFMPEG_PATH || "ffmpeg",
    serviceToken: process.env.RENDER_SERVICE_TOKEN || "",
    port: Number(process.env.RENDER_SERVICE_PORT || 4320),
    maxConcurrent: Math.max(1, Number(process.env.RENDER_MAX_CONCURRENT || 1)),
    momentLimit: Math.max(1, Number(process.env.RENDER_MOMENT_LIMIT || 1)),
    captionMode: process.env.RENDER_CAPTION_MODE?.trim().toLowerCase() || "always",
    visibility: process.env.YOUTUBE_VISIBILITY || "public",
    workRoot: resolve(process.env.RENDER_WORK_DIR || "work/render-jobs"),
  };
}

async function main() {
  const config = loadConfig();
  if (process.argv.includes("--check")) {
    const ffmpeg = binaryReadiness(config.ffmpegPath, ["-version"]);
    const rendererReady = await access(config.renderScript)
      .then(() => true)
      .catch(() => false);
    const ready = ffmpeg.ready && rendererReady;
    process.stdout.write(`${JSON.stringify({ ready, ffmpeg, rendererReady }, null, 2)}\n`);
    process.exitCode = ready ? 0 : 1;
    return;
  }
  if (config.serviceToken.length < 24) {
    throw new Error("RENDER_SERVICE_TOKEN must be at least 24 characters.");
  }
  if (!["private", "unlisted", "public"].includes(config.visibility)) {
    throw new Error("YOUTUBE_VISIBILITY must be private, unlisted, or public.");
  }
  if (!["always", "auto", "never"].includes(config.captionMode)) {
    throw new Error("RENDER_CAPTION_MODE must be always, auto, or never.");
  }
  await mkdir(config.workRoot, { recursive: true });
  const server = createRenderServer(config);
  server.listen(config.port, "127.0.0.1", () => {
    process.stdout.write(
      `ClipPilot render worker listening on http://127.0.0.1:${config.port}\n`,
    );
  });
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
