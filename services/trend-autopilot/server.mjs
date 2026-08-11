#!/usr/bin/env node

import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildUploadMetadata,
  parseUploadArgs,
  uploadToYouTube,
} from "../youtube-uploader/cli.mjs";
import { createSrt, ffmpegArgs } from "../../scripts/render-clips.mjs";

const categories = new Set(["0", "10", "17", "20", "24", "25", "28"]);
const visibilities = new Set(["private", "unlisted", "public"]);
const videoExtensions = new Set([".mp4", ".mkv", ".webm", ".mov", ".m4v"]);
const captionExtensions = new Set([".vtt", ".srt"]);

export function defaultTrendSettings() {
  return {
    enabled: false,
    autoUpload: false,
    region: "US",
    categoryId: "0",
    intervalMinutes: 360,
    maxPerRun: 1,
    visibility: "private",
    aiProvider:
      process.env.AI_PROVIDER_DEFAULT === "gemini" ? "gemini" : "openrouter",
    allowedChannelIds: [],
  };
}

export function normalizeTrendSettings(input, current = defaultTrendSettings()) {
  const region = String(input.region ?? current.region)
    .trim()
    .toUpperCase();
  const categoryId = String(input.categoryId ?? current.categoryId);
  const visibility = String(input.visibility ?? current.visibility).toLowerCase();
  return {
    enabled:
      input.enabled === undefined ? Boolean(current.enabled) : Boolean(input.enabled),
    autoUpload:
      input.autoUpload === undefined
        ? Boolean(current.autoUpload)
        : Boolean(input.autoUpload),
    region: /^[A-Z]{2}$/.test(region) ? region : "US",
    categoryId: categories.has(categoryId) ? categoryId : "0",
    intervalMinutes: Math.max(
      15,
      Math.min(1440, Math.round(Number(input.intervalMinutes ?? current.intervalMinutes) || 360)),
    ),
    maxPerRun: Math.max(
      1,
      Math.min(5, Math.round(Number(input.maxPerRun ?? current.maxPerRun) || 1)),
    ),
    visibility: visibilities.has(visibility) ? visibility : "private",
    aiProvider:
      String(input.aiProvider ?? current.aiProvider) === "gemini"
        ? "gemini"
        : "openrouter",
    allowedChannelIds: Array.from(
      new Set(
        (Array.isArray(input.allowedChannelIds)
          ? input.allowedChannelIds
          : current.allowedChannelIds ?? []
        )
          .map((value) => String(value).trim())
          .filter((value) => /^UC[A-Za-z0-9_-]{20,30}$/.test(value)),
      ),
    ).slice(0, 50),
  };
}

export function buildTrendingApiUrl(settings, maxResults = 25) {
  const url = new URL("https://www.googleapis.com/youtube/v3/videos");
  url.searchParams.set("part", "snippet,statistics,status,contentDetails");
  url.searchParams.set("chart", "mostPopular");
  url.searchParams.set("regionCode", settings.region);
  url.searchParams.set("maxResults", String(Math.max(1, Math.min(50, maxResults))));
  if (settings.categoryId !== "0") {
    url.searchParams.set("videoCategoryId", settings.categoryId);
  }
  return url;
}

export function candidateEligibility(video, settings) {
  const creativeCommons = video.status?.license === "creativeCommon";
  const allowedChannel = settings.allowedChannelIds.includes(
    video.snippet?.channelId ?? "",
  );
  return {
    eligible: creativeCommons || allowedChannel,
    basis: creativeCommons
      ? "creative_commons"
      : allowedChannel
        ? "allowed_channel"
        : "discovery_only",
  };
}

function compactCandidate(video, settings) {
  const eligibility = candidateEligibility(video, settings);
  return {
    id: video.id,
    url: `https://www.youtube.com/watch?v=${video.id}`,
    title: video.snippet?.title ?? "Untitled video",
    channelId: video.snippet?.channelId ?? "",
    channelTitle: video.snippet?.channelTitle ?? "Unknown channel",
    thumbnailUrl:
      video.snippet?.thumbnails?.medium?.url ??
      video.snippet?.thumbnails?.default?.url ??
      "",
    publishedAt: video.snippet?.publishedAt ?? null,
    viewCount: Number(video.statistics?.viewCount ?? 0),
    duration: video.contentDetails?.duration ?? null,
    license: video.status?.license ?? "youtube",
    ...eligibility,
    status: eligibility.eligible ? "ready" : "suggestion",
    discoveredAt: Date.now(),
    error: null,
    uploadedUrl: null,
  };
}

export async function discoverTrending(fetchImpl, apiKey, settings) {
  if (!apiKey) throw new Error("YOUTUBE_DATA_API_KEY is not configured.");
  const url = buildTrendingApiUrl(settings);
  url.searchParams.set("key", apiKey);
  const response = await fetchImpl(url);
  if (!response.ok) {
    const details = await response.text();
    throw new Error(
      `YouTube trending discovery failed (${response.status}): ${details.slice(0, 300)}`,
    );
  }
  const payload = await response.json();
  return (Array.isArray(payload.items) ? payload.items : []).map((video) =>
    compactCandidate(video, settings),
  );
}

export function parseCaptionTranscript(value) {
  const lines = String(value)
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
  const output = [];
  let timestamp = "";
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const match = line.match(
      /(\d{2}:)?(\d{2}):(\d{2})[.,](\d{3})\s+-->\s+/,
    );
    if (match) {
      timestamp = match[1]
        ? `${match[1]}${match[2]}:${match[3]}`
        : `00:${match[2]}:${match[3]}`;
      continue;
    }
    if (
      !line ||
      /^WEBVTT|^Kind:|^Language:|^\d+$/.test(line) ||
      line.startsWith("NOTE")
    ) {
      continue;
    }
    const text = line
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();
    if (text && output.at(-1)?.text !== text) {
      output.push({ timestamp, text });
    }
  }
  return output
    .map((cue) => `[${cue.timestamp || "00:00:00"}] ${cue.text}`)
    .join("\n")
    .slice(0, 120_000);
}

export function buildTrendYtDlpArgs(candidate, outputDirectory) {
  return [
    "--no-playlist",
    "--restrict-filenames",
    "--write-subs",
    "--write-auto-subs",
    "--sub-langs",
    "en.*,en",
    "--sub-format",
    "vtt/srt/best",
    "--format",
    "bv*+ba/b",
    "--merge-output-format",
    "mp4",
    "--paths",
    outputDirectory,
    "--output",
    "source.%(ext)s",
    "--",
    candidate.url,
  ];
}

function commandReadiness(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  return {
    ready: result.status === 0,
    version:
      result.status === 0
        ? `${result.stdout ?? result.stderr}`.trim().split(/\r?\n/)[0]
        : null,
    error:
      result.status === 0
        ? null
        : result.error?.message ||
          result.stderr?.trim() ||
          `${command} is unavailable.`,
  };
}

async function runCommand(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout = `${stdout}${chunk}`.slice(-30_000);
  });
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-30_000);
  });
  const code = await new Promise((resolveClose, reject) => {
    child.once("error", reject);
    child.once("close", resolveClose);
  });
  if (code !== 0) {
    throw new Error(
      `${command} failed: ${(stderr || stdout || `exit ${code}`).slice(-1000)}`,
    );
  }
  return { stdout, stderr };
}

async function findDownloadedArtifacts(outputDirectory) {
  const files = await readdir(outputDirectory);
  const media = files.find((name) =>
    videoExtensions.has(extname(name).toLowerCase()),
  );
  const captions = files.find((name) =>
    captionExtensions.has(extname(name).toLowerCase()),
  );
  if (!media) throw new Error("yt-dlp completed without a video file.");
  if (!captions) {
    throw new Error(
      "No English captions were available. Trend AutoPilot skips sources without captions.",
    );
  }
  return {
    media: join(outputDirectory, media),
    captions: join(outputDirectory, captions),
  };
}

function analysisPrompt(candidate, transcript) {
  return [
    "You are ClipPilot's low-cost YouTube Shorts editor.",
    "Return strict JSON with summary and exactly one best moment.",
    "The moment needs startSeconds, endSeconds, title, hook, captionLines (2-5 short strings), socialCaption, hashtags (3-6 including #Shorts), rationale, confidence.",
    "Choose a self-contained 20-60 second moment and use only timestamps present in the transcript.",
    `Original title: ${candidate.title}`,
    `Original channel: ${candidate.channelTitle}`,
    `Transcript:\n${transcript}`,
  ].join("\n\n");
}

function normalizePlan(value, candidate) {
  const plan = value && typeof value === "object" ? value : {};
  const moments = Array.isArray(plan.moments) ? plan.moments : [];
  const normalized = moments
    .filter(
      (moment) =>
        Number.isFinite(moment?.startSeconds) &&
        Number.isFinite(moment?.endSeconds) &&
        moment.endSeconds > moment.startSeconds,
    )
    .slice(0, 1)
    .map((moment) => ({
      ...moment,
      title: String(moment.title || candidate.title).slice(0, 100),
      hook: String(moment.hook || moment.title || candidate.title),
      captionLines: Array.isArray(moment.captionLines)
        ? moment.captionLines.map(String).slice(0, 5)
        : [String(moment.hook || candidate.title)],
      socialCaption: `${String(moment.socialCaption || moment.hook || "").trim()}\n\nSource: ${candidate.url}\nOriginal channel: ${candidate.channelTitle}`.trim(),
      hashtags: Array.isArray(moment.hashtags)
        ? moment.hashtags.map(String).slice(0, 6)
        : ["#Shorts"],
      rationale: String(moment.rationale || "Strong self-contained moment."),
      confidence: Math.max(0, Math.min(1, Number(moment.confidence) || 0.7)),
    }));
  if (!moments.length) throw new Error("The AI provider returned no valid clip moment.");
  return {
    summary: String(plan.summary || `Trend clip from ${candidate.title}`),
    moments: normalized,
  };
}

async function analyzeWithOpenRouter(candidate, transcript, config) {
  if (!config.openRouterKey) {
    throw new Error("OPENROUTER_API_KEY is not configured.");
  }
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.openRouterKey}`,
      "content-type": "application/json",
      "X-Title": "ClipPilot Trend AutoPilot",
    },
    body: JSON.stringify({
      model: config.openRouterModel,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: analysisPrompt(candidate, transcript),
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(
      `OpenRouter analysis failed (${response.status}): ${(await response.text()).slice(0, 500)}`,
    );
  }
  const payload = await response.json();
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new Error("OpenRouter returned an empty analysis.");
  return normalizePlan(
    JSON.parse(String(content).replace(/^```json\s*|\s*```$/g, "")),
    candidate,
  );
}

async function analyzeWithGemini(candidate, transcript, config) {
  if (!config.geminiKey) throw new Error("GEMINI_API_KEY is not configured.");
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": config.geminiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: analysisPrompt(candidate, transcript) }],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
        },
      }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Gemini analysis failed (${response.status}): ${(await response.text()).slice(0, 500)}`,
    );
  }
  const payload = await response.json();
  const content = payload.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? "")
    .join("");
  if (!content) throw new Error("Gemini returned an empty analysis.");
  return normalizePlan(JSON.parse(content), candidate);
}

async function processCandidate(candidate, settings, config) {
  const outputDirectory = join(config.workRoot, candidate.id);
  await mkdir(outputDirectory, { recursive: true });
  await runCommand(
    config.ytDlpBinary,
    buildTrendYtDlpArgs(candidate, outputDirectory),
    { cwd: outputDirectory },
  );
  const artifacts = await findDownloadedArtifacts(outputDirectory);
  const transcript = parseCaptionTranscript(
    await readFile(artifacts.captions, "utf8"),
  );
  if (transcript.length < 80) {
    throw new Error("The downloaded captions were too short for clip selection.");
  }
  const plan =
    settings.aiProvider === "gemini"
      ? await analyzeWithGemini(candidate, transcript, config)
      : await analyzeWithOpenRouter(candidate, transcript, config);
  const planPath = join(outputDirectory, "clip-plan.json");
  const subtitlePath = join(outputDirectory, "clip-01.srt");
  const outputPath = join(outputDirectory, "clip-01.mp4");
  await writeFile(planPath, JSON.stringify(plan, null, 2), "utf8");
  await writeFile(subtitlePath, createSrt(plan.moments[0]), "utf8");
  await runCommand(
    config.ffmpegBinary,
    ffmpegArgs({
      input: artifacts.media,
      output: outputPath,
      subtitle: subtitlePath,
      moment: plan.moments[0],
      burnCaptions: true,
    }),
    { cwd: outputDirectory },
  );
  const uploadOptions = parseUploadArgs([
    "--file",
    outputPath,
    "--plan",
    planPath,
    "--moment",
    "0",
    "--visibility",
    settings.visibility,
    "--profile",
    config.youtubeProfile,
  ]);
  const result = await uploadToYouTube(
    uploadOptions,
    buildUploadMetadata(uploadOptions, plan),
  );
  return {
    outputPath,
    planPath,
    uploadedUrl: result.videoUrl,
    visibility: result.visibility,
  };
}

function safeError(error) {
  return String(error instanceof Error ? error.message : error)
    .replaceAll(/\x1b\[[0-9;]*m/g, "")
    .slice(-1200);
}

async function loadState(config) {
  try {
    const parsed = JSON.parse(await readFile(config.stateFile, "utf8"));
    return {
      settings: normalizeTrendSettings(parsed.settings ?? {}),
      candidates: Array.isArray(parsed.candidates) ? parsed.candidates : [],
      running: false,
      lastRunAt: parsed.lastRunAt ?? null,
      nextRunAt: parsed.nextRunAt ?? null,
      lastError: parsed.lastError ?? null,
    };
  } catch {
    return {
      settings: defaultTrendSettings(),
      candidates: [],
      running: false,
      lastRunAt: null,
      nextRunAt: null,
      lastError: null,
    };
  }
}

async function saveState(config, state) {
  await mkdir(dirname(config.stateFile), { recursive: true });
  await writeFile(
    config.stateFile,
    JSON.stringify({ ...state, running: false }, null, 2),
    "utf8",
  );
}

function publicState(state, config) {
  const ready = readiness(config);
  return {
    settings: state.settings,
    candidates: state.candidates.slice(0, 50),
    running: state.running,
    lastRunAt: state.lastRunAt,
    nextRunAt: state.nextRunAt,
    lastError: state.lastError,
    ready,
  };
}

function readiness(config) {
  const ytDlp = commandReadiness(config.ytDlpBinary, ["--version"]);
  const ffmpeg = commandReadiness(config.ffmpegBinary, ["-version"]);
  return {
    youtubeDataApi: Boolean(config.youtubeDataApiKey),
    ai: {
      openrouter: Boolean(config.openRouterKey),
      gemini: Boolean(config.geminiKey),
    },
    ytDlp: ytDlp.ready,
    ffmpeg: ffmpeg.ready,
    playwrightProfile: config.youtubeProfile,
    details: { ytDlp, ffmpeg },
  };
}

function mergeCandidates(existing, discovered) {
  const byId = new Map(existing.map((candidate) => [candidate.id, candidate]));
  for (const candidate of discovered) {
    const previous = byId.get(candidate.id);
    byId.set(candidate.id, {
      ...candidate,
      ...(previous
        ? {
            status: previous.status,
            error: previous.error,
            uploadedUrl: previous.uploadedUrl,
            discoveredAt: previous.discoveredAt,
          }
        : {}),
    });
  }
  return [...byId.values()]
    .sort((left, right) => right.discoveredAt - left.discoveredAt)
    .slice(0, 100);
}

async function runCycle(state, config) {
  if (state.running) return;
  state.running = true;
  state.lastError = null;
  try {
    const discovered = await discoverTrending(
      fetch,
      config.youtubeDataApiKey,
      state.settings,
    );
    state.candidates = mergeCandidates(state.candidates, discovered);
    if (state.settings.autoUpload) {
      const selected = state.candidates
        .filter((candidate) => candidate.eligible && candidate.status === "ready")
        .slice(0, state.settings.maxPerRun);
      for (const candidate of selected) {
        candidate.status = "processing";
        candidate.error = null;
        await saveState(config, state);
        try {
          const result = await processCandidate(candidate, state.settings, config);
          candidate.status = "uploaded";
          candidate.uploadedUrl = result.uploadedUrl;
          candidate.visibility = result.visibility;
          candidate.outputPath = result.outputPath;
          candidate.completedAt = Date.now();
        } catch (error) {
          candidate.status = "failed";
          candidate.error = safeError(error);
        }
      }
    }
    state.lastRunAt = Date.now();
    state.nextRunAt =
      state.lastRunAt + state.settings.intervalMinutes * 60_000;
  } catch (error) {
    state.lastError = safeError(error);
    state.lastRunAt = Date.now();
    state.nextRunAt =
      state.lastRunAt + state.settings.intervalMinutes * 60_000;
  } finally {
    state.running = false;
    await saveState(config, state);
  }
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
    if (length > 100_000) throw new Error("Request body is too large.");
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

function loadConfig() {
  return {
    port: Number(process.env.TREND_AUTOPILOT_PORT || 4318),
    serviceToken: process.env.TREND_AUTOPILOT_SERVICE_TOKEN || "",
    youtubeDataApiKey: process.env.YOUTUBE_DATA_API_KEY || "",
    openRouterKey: process.env.OPENROUTER_API_KEY || "",
    openRouterModel:
      process.env.OPENROUTER_LITE_MODEL || "qwen/qwen3-14b",
    geminiKey: process.env.GEMINI_API_KEY || "",
    geminiModel:
      process.env.GEMINI_LITE_MODEL || "gemini-3.5-flash-lite",
    ytDlpBinary: process.env.YTDLP_PATH || "yt-dlp",
    ffmpegBinary: process.env.FFMPEG_PATH || "ffmpeg",
    youtubeProfile:
      process.env.YOUTUBE_PROFILE || ".clippilot-youtube-profile",
    workRoot: resolve(
      process.env.TREND_AUTOPILOT_WORK_DIR || "work/trend-autopilot",
    ),
    stateFile: resolve(
      process.env.TREND_AUTOPILOT_STATE_FILE ||
        ".clippilot-trends/state.json",
    ),
  };
}

export async function createTrendAutopilot(config = loadConfig()) {
  const state = await loadState(config);
  const tick = () => {
    if (
      state.settings.enabled &&
      !state.running &&
      (!state.nextRunAt || Date.now() >= state.nextRunAt)
    ) {
      void runCycle(state, config);
    }
  };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") {
        return sendJson(response, 200, {
          service: "clippilot-trend-autopilot",
          ...publicState(state, config),
        });
      }
      if (!authorized(request, config.serviceToken)) {
        return sendJson(response, 401, { error: "Invalid service token." });
      }
      if (request.method === "GET" && url.pathname === "/state") {
        return sendJson(response, 200, publicState(state, config));
      }
      if (request.method === "PUT" && url.pathname === "/settings") {
        state.settings = normalizeTrendSettings(
          await readJson(request),
          state.settings,
        );
        state.nextRunAt = state.settings.enabled ? Date.now() : null;
        await saveState(config, state);
        tick();
        return sendJson(response, 200, publicState(state, config));
      }
      if (request.method === "POST" && url.pathname === "/run") {
        if (state.running) {
          return sendJson(response, 409, { error: "A trend run is already active." });
        }
        void runCycle(state, config);
        return sendJson(response, 202, publicState(state, config));
      }
      return sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      return sendJson(response, 400, { error: safeError(error) });
    }
  });
  return {
    server,
    state,
    tick,
    close: async () => {
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

async function main() {
  const config = loadConfig();
  if (process.argv.includes("--check")) {
    process.stdout.write(`${JSON.stringify(readiness(config), null, 2)}\n`);
    return;
  }
  if (config.serviceToken.length < 24) {
    throw new Error(
      "TREND_AUTOPILOT_SERVICE_TOKEN must be at least 24 characters.",
    );
  }
  await mkdir(config.workRoot, { recursive: true });
  if (process.argv.includes("--clear-failed")) {
    const state = await loadState(config);
    state.candidates = state.candidates.filter(
      (candidate) => candidate.status !== "failed",
    );
    await saveState(config, state);
  }
  const autopilot = await createTrendAutopilot(config);
  if (process.argv.includes("--once")) {
    await runCycle(autopilot.state, config);
    process.stdout.write(
      `${JSON.stringify(publicState(autopilot.state, config), null, 2)}\n`,
    );
    return;
  }
  autopilot.server.listen(config.port, "127.0.0.1", () => {
    process.stdout.write(
      `ClipPilot Trend AutoPilot listening on http://127.0.0.1:${config.port}\n`,
    );
  });
  const interval = setInterval(autopilot.tick, 60_000);
  interval.unref();
  autopilot.tick();
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    process.stderr.write(`${safeError(error)}\n`);
    process.exitCode = 1;
  });
}
