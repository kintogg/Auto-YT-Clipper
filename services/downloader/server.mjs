#!/usr/bin/env node

import { execFile, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { selectRandomThirtyMinuteWindow } from "../../lib/media-window.mjs";
import { sliceCaptionWindow } from "../../lib/transcript.mjs";

const execFileAsync = promisify(execFile);

const videoExtensions = new Set([
  ".mp4",
  ".mkv",
  ".webm",
  ".mov",
  ".m4v",
  ".avi",
  ".flv",
]);
const captionExtensions = new Set([".vtt", ".srt"]);

export function normalizeYouTubeVideoUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    throw new Error("Invalid YouTube video URL.");
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const isYouTube = host === "youtube.com" || host === "m.youtube.com";
  const isShort = host === "youtu.be";
  if (!isYouTube && !isShort) throw new Error("Only YouTube video URLs are accepted.");
  if (url.searchParams.has("list") || url.pathname.startsWith("/playlist")) {
    throw new Error("Playlists are not supported.");
  }
  const id = isShort
    ? url.pathname.split("/").filter(Boolean)[0]
    : url.pathname === "/watch"
      ? url.searchParams.get("v")
      : url.pathname.match(/^\/(?:shorts|live|embed)\/([^/?]+)/)?.[1];
  if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    throw new Error("The URL does not identify one YouTube video.");
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
}

export function buildYtDlpArgs({
  sourceUrl,
  outputDirectory,
  maxBytes,
  cookiesFile,
  browserProfile,
  jsRuntime,
  downloadWindow,
}) {
  const cookieArgs = browserProfile
    ? ["--cookies-from-browser", `chromium:${browserProfile}`]
    : cookiesFile
      ? ["--cookies", cookiesFile]
      : [];
  return [
    "--no-playlist",
    "--newline",
    "--restrict-filenames",
    ...(jsRuntime ? ["--js-runtimes", jsRuntime] : []),
    "--sleep-requests",
    "0.75",
    "--sleep-subtitles",
    "5",
    "--retry-sleep",
    "http:linear=5:30:5",
    ...cookieArgs,
    "--write-subs",
    "--write-auto-subs",
    "--sub-langs",
    "en.*,en",
    "--sub-format",
    "vtt/srt/best",
    ...(downloadWindow
      ? [
          ...(downloadWindow.liveFromStart ? ["--live-from-start"] : []),
          "--download-sections",
          `*${downloadWindow.startSeconds}-${downloadWindow.endSeconds}`,
          "--force-keyframes-at-cuts",
        ]
      : []),
    "--format",
    buildYtDlpFormatSelector({ downloadWindow, maxBytes }),
    "--merge-output-format",
    "mp4",
    "--max-filesize",
    String(maxBytes),
    "--paths",
    outputDirectory,
    "--output",
    "source.%(ext)s",
    "--print",
    "after_move:YTDLP_FILE:%(filepath)s",
    "--progress-template",
    "download:YTDLP_PROGRESS:%(progress._percent_str)s",
    "--",
    normalizeYouTubeVideoUrl(sourceUrl),
  ];
}

export function buildYtDlpFormatSelector({ downloadWindow, maxBytes }) {
  if (downloadWindow) {
    return "bv[height<=720]+ba/b[height<=720][vcodec!=none]";
  }
  const videoBudget = Math.max(20_000_000, Math.floor(Number(maxBytes) * 0.92));
  return [
    `bv[height<=1080][filesize_approx<${videoBudget}]+ba`,
    `bv[height<=1080][filesize<${videoBudget}]+ba`,
    `b[height<=1080][filesize_approx<${Math.floor(Number(maxBytes))}][vcodec!=none]`,
    "bv[height<=1080]+ba/b[height<=1080][vcodec!=none]",
  ].join("/");
}

export function normalizeDownloadWindow(value) {
  if (value === undefined || value === null) return null;
  const input = typeof value === "object" ? value : {};
  const startSeconds = Number(input.startSeconds);
  const endSeconds = Number(input.endSeconds);
  if (
    !Number.isInteger(startSeconds) ||
    !Number.isInteger(endSeconds) ||
    startSeconds < 0 ||
    endSeconds <= startSeconds ||
    endSeconds - startSeconds > 1800 ||
    endSeconds > 24 * 60 * 60
  ) {
    throw new Error("Download windows must be a valid range of 30 minutes or less.");
  }
  return { startSeconds, endSeconds, liveFromStart: Boolean(input.liveFromStart) };
}

export function buildYtDlpMetadataArgs({ sourceUrl, cookiesFile, browserProfile, jsRuntime }) {
  return [
    "--no-playlist",
    "--skip-download",
    "--dump-single-json",
    "--no-warnings",
    ...(jsRuntime ? ["--js-runtimes", jsRuntime] : []),
    ...(cookiesFile
      ? ["--cookies", cookiesFile]
      : browserProfile
        ? ["--cookies-from-browser", `chromium:${browserProfile}`]
        : []),
    "--",
    normalizeYouTubeVideoUrl(sourceUrl),
  ];
}

async function probeVideoMetadata(job, config) {
  const { stdout } = await execFileAsync(
    config.binary,
    buildYtDlpMetadataArgs({
      sourceUrl: job.sourceUrl,
      cookiesFile: config.cookiesFile,
      browserProfile: config.browserProfile,
      jsRuntime: config.jsRuntime,
    }),
    {
      encoding: "utf8",
      timeout: 90_000,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return JSON.parse(stdout);
}

export function parseProgressLine(line) {
  const match = line.match(/YTDLP_PROGRESS:\s*([\d.]+)%?/);
  if (!match) return null;
  return Math.max(0, Math.min(100, Math.round(Number(match[1]))));
}

function authorized(request, expectedToken) {
  const header = request.headers.authorization ?? "";
  const actual = header.startsWith("Bearer ") ? header.slice(7) : "";
  const expected = Buffer.from(expectedToken);
  const received = Buffer.from(actual);
  return (
    expected.length === received.length &&
    timingSafeEqual(expected, received)
  );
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

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function postEvent(job, payload) {
  const response = await fetch(job.callbackEventsUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${job.callbackToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`ClipPilot rejected a download status event (${response.status}).`);
  }
}

function contentType(filePath) {
  const extension = extname(filePath).toLowerCase();
  const types = {
    ".mp4": "video/mp4",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".m4v": "video/mp4",
    ".avi": "video/x-msvideo",
    ".flv": "video/x-flv",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".opus": "audio/opus",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".vtt": "text/vtt",
    ".srt": "application/x-subrip",
  };
  return types[extension] ?? "application/octet-stream";
}

async function findArtifacts(outputDirectory, reportedPath) {
  const files = await readdir(outputDirectory);
  const fullPaths = files.map((name) => join(outputDirectory, name));
  const reported =
    reportedPath && fullPaths.includes(resolve(reportedPath))
      ? resolve(reportedPath)
      : null;
  const videoCandidates = await Promise.all(
    fullPaths
      .filter((file) => {
        const extension = extname(file).toLowerCase();
        const name = file.split(/[\\/]/).at(-1);
        return (
          videoExtensions.has(extension) &&
          !name.endsWith(".part") &&
          !/\.f\d+(?:-\d+)?\.[^.]+$/i.test(name)
        );
      })
      .map(async (file) => ({ file, size: (await stat(file)).size })),
  );
  videoCandidates.sort((left, right) => right.size - left.size);
  const media =
    videoCandidates.find((candidate) => candidate.file === reported)?.file ??
    videoCandidates[0]?.file;
  const captions = fullPaths.find((file) =>
    captionExtensions.has(extname(file).toLowerCase()),
  );
  if (!media) {
    throw new Error(
      "yt-dlp completed without a final merged video artifact.",
    );
  }
  return { media, captions };
}

export function buildUploadRanges(
  sizeBytes,
  chunkBytes = 5 * 1024 * 1024,
) {
  if (
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes <= 0 ||
    !Number.isSafeInteger(chunkBytes) ||
    chunkBytes <= 0
  ) {
    throw new Error("Artifact and chunk sizes must be positive integers.");
  }
  const ranges = [];
  for (let start = 0, partNumber = 1; start < sizeBytes; partNumber += 1) {
    const length = Math.min(chunkBytes, sizeBytes - start);
    ranges.push({ partNumber, start, length });
    start += length;
  }
  return ranges;
}

export function estimateSectionProgress(downloadedBytes, maxBytes) {
  const downloaded = Math.max(0, Number(downloadedBytes) || 0);
  const limit = Math.max(1, Number(maxBytes) || 1);
  return Math.max(1, Math.min(90, Math.floor((downloaded / limit) * 90)));
}

async function partialMediaBytes(outputDirectory) {
  const files = await readdir(outputDirectory);
  const candidates = files.filter((name) =>
    /\.(?:mp4|mkv|webm|mov|m4v|avi|flv)(?:\.part)?$/i.test(name),
  );
  const sizes = await Promise.all(
    candidates.map((name) => stat(join(outputDirectory, name)).then((value) => value.size)),
  );
  return sizes.reduce((total, size) => total + size, 0);
}

async function callbackJson(job, url, options) {
  const response = await fetch(url, {
    ...options,
    headers: {
      authorization: `Bearer ${job.callbackToken}`,
      ...(options.headers ?? {}),
    },
  });
  if (!response.ok) {
    const details = await response.text();
    throw new Error(
      `ClipPilot rejected the downloaded artifact (${response.status}): ${details.slice(0, 300)}`,
    );
  }
  return response.json();
}

async function uploadArtifact(job, filePath, kind) {
  const details = await stat(filePath);
  if (kind === "media" && details.size > job.maxBytes) {
    throw new Error("Downloaded media exceeds the configured size limit.");
  }
  const artifact = {
    kind,
    filename: filePath.split(/[\\/]/).at(-1),
    contentType: contentType(filePath),
    sizeBytes: details.size,
  };
  const beginUrl = new URL(job.callbackCompleteUrl);
  beginUrl.searchParams.set("phase", "begin");
  const begun = await callbackJson(job, beginUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(artifact),
  });
  const uploadId = String(begun.uploadId ?? "");
  if (!uploadId) throw new Error("ClipPilot did not create a multipart upload.");

  const file = await open(filePath, "r");
  const parts = [];
  try {
    for (const range of buildUploadRanges(details.size)) {
      const buffer = Buffer.allocUnsafe(range.length);
      const result = await file.read(
        buffer,
        0,
        range.length,
        range.start,
      );
      if (result.bytesRead !== range.length) {
        throw new Error("Could not read the complete artifact upload chunk.");
      }
      const partUrl = new URL(job.callbackCompleteUrl);
      const query = {
        phase: "part",
        uploadId,
        partNumber: String(range.partNumber),
        kind: artifact.kind,
        filename: artifact.filename,
        contentType: artifact.contentType,
        sizeBytes: String(artifact.sizeBytes),
      };
      for (const [key, value] of Object.entries(query)) {
        partUrl.searchParams.set(key, value);
      }
      const uploaded = await callbackJson(job, partUrl, {
        method: "PUT",
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(buffer.length),
        },
        body: buffer,
      });
      parts.push({
        partNumber: Number(uploaded.partNumber),
        etag: String(uploaded.etag),
      });
    }
  } finally {
    await file.close();
  }

  const completeUrl = new URL(job.callbackCompleteUrl);
  completeUrl.searchParams.set("phase", "complete");
  await callbackJson(job, completeUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ artifact, uploadId, parts }),
  });
  return artifact;
}

async function uploadArtifacts(job, artifacts) {
  const media = await uploadArtifact(job, artifacts.media, "media");
  const captions = artifacts.captions
    ? await uploadArtifact(job, artifacts.captions, "captions")
    : null;
  const finalizeUrl = new URL(job.callbackCompleteUrl);
  finalizeUrl.searchParams.set("phase", "finalize");
  return callbackJson(job, finalizeUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ media, captions }),
  });
}

async function triggerAutomaticAnalysis(job, config, sourceId) {
  if (!config.sessionToken || !sourceId) return;
  const origin = new URL(job.callbackCompleteUrl).origin;
  const response = await fetch(`${origin}/api/jobs`, {
    method: "POST",
    headers: {
      cookie: `clippilot_session=${encodeURIComponent(config.sessionToken)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sourceId,
      transcriptSource: "provided_captions",
    }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `Automatic AI analysis returned ${response.status}.`);
  }
}

function cleanError(value) {
  return String(value || "yt-dlp download failed.")
    .replaceAll(/\x1b\[[0-9;]*m/g, "")
    .slice(-1000);
}

async function safeCleanup(baseDirectory, targetDirectory) {
  const base = await realpath(baseDirectory);
  const target = resolve(targetDirectory);
  const prefix = `${base}${process.platform === "win32" ? "\\" : "/"}`;
  if (!target.startsWith(prefix)) {
    throw new Error("Refusing to clean a path outside the download workspace.");
  }
  await rm(target, { recursive: true, force: true });
}

async function processDownload(job, config) {
  const outputDirectory = join(config.workRoot, job.jobId);
  await mkdir(outputDirectory, { recursive: true });
  await postEvent(job, { status: "downloading", progressPercent: 0 });
  let reportedPath = "";
  let lastProgress = -5;
  let stderr = "";
  let progressTimer = null;
  let progressUpdateRunning = false;
  let lastActivityAt = Date.now();
  let lastPartialBytes = 0;
  let terminationReason = null;
  let absoluteTimer = null;
  let forceKillTimer = null;

  try {
    let downloadWindow = job.downloadWindow;
    if (!downloadWindow && job.randomThirtyMinuteWindow) {
      const metadata = await probeVideoMetadata(job, config);
      downloadWindow = selectRandomThirtyMinuteWindow(
        job.sourceUrl,
        metadata.duration,
      );
      if (downloadWindow && metadata.live_status === "is_live") {
        downloadWindow.liveFromStart = true;
      }
    }
    const args = buildYtDlpArgs({
      sourceUrl: job.sourceUrl,
      outputDirectory,
      maxBytes: job.maxBytes,
      cookiesFile: config.cookiesFile,
      browserProfile: config.browserProfile,
      jsRuntime: config.jsRuntime,
      downloadWindow,
    });
    const child = spawn(config.binary, args, {
      cwd: outputDirectory,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    const terminate = (reason) => {
      if (terminationReason) return;
      terminationReason = reason;
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } else {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
        forceKillTimer = setTimeout(() => {
          if (child.exitCode !== null) return;
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }, 10_000);
        forceKillTimer.unref();
      }
    };
    absoluteTimer = setTimeout(
      () => terminate("The download exceeded the maximum processing time."),
      config.downloadTimeoutMs,
    );
    absoluteTimer.unref();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      lastActivityAt = Date.now();
      for (const line of chunk.split(/\r?\n/)) {
        const progress = parseProgressLine(line);
        if (progress !== null && progress >= lastProgress + 5) {
          lastProgress = progress;
          void postEvent(job, {
            status: "downloading",
            progressPercent: progress,
          }).catch(() => undefined);
        }
        if (line.startsWith("YTDLP_FILE:")) {
          reportedPath = line.slice("YTDLP_FILE:".length).trim();
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      lastActivityAt = Date.now();
      stderr = `${stderr}${chunk}`.slice(-20_000);
    });
    if (downloadWindow) {
      progressTimer = setInterval(() => {
        if (progressUpdateRunning) return;
        progressUpdateRunning = true;
        void partialMediaBytes(outputDirectory)
          .then((downloadedBytes) => {
            if (downloadedBytes > lastPartialBytes) {
              lastPartialBytes = downloadedBytes;
              lastActivityAt = Date.now();
            } else if (Date.now() - lastActivityAt > config.downloadStallMs) {
              terminate("The download stalled without receiving media data.");
              return undefined;
            }
            const progress = estimateSectionProgress(downloadedBytes, job.maxBytes);
            if (progress >= lastProgress + 2) {
              lastProgress = progress;
              return postEvent(job, {
                status: "downloading",
                progressPercent: progress,
              });
            }
            return undefined;
          })
          .catch(() => undefined)
          .finally(() => {
            progressUpdateRunning = false;
          });
      }, 3_000);
      progressTimer.unref();
    }
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (progressTimer) clearInterval(progressTimer);
    progressTimer = null;
    if (absoluteTimer) clearTimeout(absoluteTimer);
    absoluteTimer = null;
    if (forceKillTimer) clearTimeout(forceKillTimer);
    forceKillTimer = null;
    if (terminationReason) throw new Error(terminationReason);
    if (exitCode !== 0) throw new Error(cleanError(stderr));

    await postEvent(job, { status: "uploading", progressPercent: 100 });
    const artifacts = await findArtifacts(outputDirectory, reportedPath);
    if (config.requireCaptions && !artifacts.captions) {
      throw new Error("YouTube did not provide English captions for this source.");
    }
    if (downloadWindow && artifacts.captions) {
      const sourceCaptions = await readFile(artifacts.captions, "utf8");
      const slicedCaptions = sliceCaptionWindow(
        sourceCaptions,
        downloadWindow.startSeconds,
        downloadWindow.endSeconds,
      );
      if (slicedCaptions.trim() === "WEBVTT") {
        throw new Error("YouTube did not provide captions for the selected live window.");
      }
      await writeFile(artifacts.captions, slicedCaptions, "utf8");
    }
    const completion = await uploadArtifacts(job, artifacts);
    await triggerAutomaticAnalysis(job, config, completion.sourceId).catch((error) => {
      console.error(
        `[downloader] ${job.jobId} finished, but analysis could not start: ${cleanError(error)}`,
      );
    });
  } catch (error) {
    await postEvent(job, {
      status: "failed",
      progressPercent: Math.max(0, lastProgress),
      error: cleanError(error instanceof Error ? error.message : error),
    }).catch(() => undefined);
  } finally {
    if (progressTimer) clearInterval(progressTimer);
    if (absoluteTimer) clearTimeout(absoluteTimer);
    if (forceKillTimer) clearTimeout(forceKillTimer);
    await safeCleanup(config.workRoot, outputDirectory).catch(() => undefined);
  }
}

function binaryReadiness(binary) {
  const result = spawnSync(binary, ["--version"], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  return {
    ready: result.status === 0,
    version: result.status === 0 ? result.stdout.trim() : null,
    error:
      result.status === 0
        ? null
        : result.error?.message || result.stderr?.trim() || "yt-dlp is unavailable.",
  };
}

export function createDownloaderServer(config) {
  const activeJobs = new Set();
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") {
        const binary = binaryReadiness(config.binary);
        const cookies = await cookiesReadiness(config);
        const readiness = {
          ...binary,
          ready: binary.ready && cookies.cookiesReady,
          ...cookies,
        };
        return sendJson(response, readiness.ready ? 200 : 503, {
          service: "clippilot-yt-dlp",
          ...readiness,
          activeJobs: activeJobs.size,
          downloadTimeoutMs: config.downloadTimeoutMs,
          downloadStallMs: config.downloadStallMs,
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
          error: "The downloader has reached its concurrency limit.",
        });
      }
      const body = await readJson(request);
      const job = {
        jobId: String(body.jobId ?? ""),
        sourceUrl: normalizeYouTubeVideoUrl(body.sourceUrl),
        maxBytes: Math.min(
          config.maxBytes,
          Math.max(1, Number(body.maxBytes) || config.maxBytes),
        ),
        callbackEventsUrl: new URL(String(body.callbackEventsUrl)).toString(),
        callbackCompleteUrl: new URL(String(body.callbackCompleteUrl)).toString(),
        callbackToken: String(body.callbackToken ?? ""),
        downloadWindow: normalizeDownloadWindow(body.downloadWindow),
        randomThirtyMinuteWindow: body.randomThirtyMinuteWindow !== false,
      };
      if (!/^[a-f0-9-]{20,50}$/i.test(job.jobId) || !job.callbackToken) {
        return sendJson(response, 400, { error: "Invalid job payload." });
      }
      activeJobs.add(job.jobId);
      void processDownload(job, config).finally(() => {
        activeJobs.delete(job.jobId);
      });
      return sendJson(response, 202, { accepted: true, jobId: job.jobId });
    } catch (error) {
      return sendJson(response, 400, {
        error: error instanceof Error ? error.message : "Invalid request.",
      });
    }
  });
}

function loadConfig() {
  const workRoot = resolve(
    process.env.YTDLP_WORK_DIR ?? ".clippilot-downloads",
  );
  const cookiesFile = process.env.YTDLP_COOKIES_FILE?.trim();
  const useBrowserCookies = /^(1|true|yes)$/i.test(
    process.env.YTDLP_USE_BROWSER_COOKIES ?? "",
  );
  const browserProfile = useBrowserCookies
    ? resolve(
        process.env.YOUTUBE_PROFILE?.trim() ||
          ".clippilot-youtube-profile",
      )
    : null;
  return {
    binary: process.env.YTDLP_PATH || "yt-dlp",
    jsRuntime: process.env.YTDLP_JS_RUNTIME?.trim() || "node",
    cookiesFile: cookiesFile ? resolve(cookiesFile) : null,
    browserProfile,
    serviceToken: process.env.YTDLP_SERVICE_TOKEN || "",
    port: Number(process.env.YTDLP_SERVICE_PORT || 4317),
    maxConcurrent: Math.max(
      1,
      Number(process.env.YTDLP_MAX_CONCURRENT || 2),
    ),
    maxBytes: Math.max(1, Number(process.env.YTDLP_MAX_BYTES || 5_000_000_000)),
    downloadTimeoutMs: Math.max(
      10 * 60_000,
      Number(process.env.YTDLP_DOWNLOAD_TIMEOUT_MS || 60 * 60_000),
    ),
    downloadStallMs: Math.max(
      2 * 60_000,
      Number(process.env.YTDLP_DOWNLOAD_STALL_MS || 10 * 60_000),
    ),
    requireCaptions: !/^(0|false|no)$/i.test(
      process.env.YTDLP_REQUIRE_CAPTIONS || "true",
    ),
    sessionToken: process.env.CLIPPILOT_SESSION_TOKEN || "",
    workRoot,
  };
}

async function cookiesReadiness({ cookiesFile, browserProfile }) {
  const source = browserProfile || cookiesFile;
  const sourceType = browserProfile
    ? "youtube-browser-profile"
    : cookiesFile
      ? "cookies-file"
      : "none";
  if (!source) {
    return {
      cookiesConfigured: false,
      cookiesReady: true,
      cookiesSource: sourceType,
      cookiesError: null,
    };
  }
  try {
    const details = await stat(source);
    const valid = browserProfile ? details.isDirectory() : details.isFile();
    if (!valid) throw new Error("Unexpected cookie source type.");
    return {
      cookiesConfigured: true,
      cookiesReady: true,
      cookiesSource: sourceType,
      cookiesError: null,
    };
  } catch {
    return {
      cookiesConfigured: true,
      cookiesReady: false,
      cookiesSource: sourceType,
      cookiesError:
        sourceType === "youtube-browser-profile"
          ? "The YouTube uploader browser profile is unavailable."
          : "The configured cookies file is unavailable or is not a regular file.",
    };
  }
}

async function main() {
  const config = loadConfig();
  if (process.argv.includes("--check")) {
    const binary = binaryReadiness(config.binary);
    const cookies = await cookiesReadiness(config);
    const readiness = {
      ...binary,
      ready: binary.ready && cookies.cookiesReady,
      ...cookies,
    };
    process.stdout.write(`${JSON.stringify(readiness, null, 2)}\n`);
    process.exitCode = readiness.ready ? 0 : 1;
    return;
  }
  if (config.serviceToken.length < 24) {
    throw new Error("YTDLP_SERVICE_TOKEN must be at least 24 characters.");
  }
  const cookies = await cookiesReadiness(config);
  if (!cookies.cookiesReady) throw new Error(cookies.cookiesError);
  await mkdir(config.workRoot, { recursive: true });
  const server = createDownloaderServer(config);
  server.listen(config.port, "127.0.0.1", () => {
    process.stdout.write(
      `ClipPilot yt-dlp service listening on http://127.0.0.1:${config.port}\n`,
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
