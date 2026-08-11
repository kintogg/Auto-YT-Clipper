import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { channelFeedUrl, parseYouTubeFeed } from "../../lib/watchlist.mjs";
import { selectRandomThirtyMinuteWindow } from "../../lib/media-window.mjs";

const port = Number(process.env.WATCHLIST_SERVICE_PORT || 4321);
const pollSeconds = Math.max(60, Number(process.env.WATCHLIST_POLL_SECONDS || 300));
const baseUrl = String(process.env.CLIPPILOT_PUBLIC_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const serviceToken = String(process.env.WATCHLIST_SERVICE_TOKEN || "");
const sessionToken = String(process.env.CLIPPILOT_SESSION_TOKEN || "");
const ytdlpPath = String(process.env.YTDLP_PATH || "yt-dlp");
const ytdlpCookiesFile = String(process.env.YTDLP_COOKIES_FILE || "").trim();
const ytdlpJsRuntime = String(
  process.env.YTDLP_JS_RUNTIME || "node:/usr/bin/node",
).trim();
const useBrowserCookies = /^(1|true|yes)$/i.test(
  process.env.YTDLP_USE_BROWSER_COOKIES || "",
);
const youtubeBrowserProfile = useBrowserCookies
  ? String(process.env.YOUTUBE_PROFILE || "").trim()
  : "";
const execFileAsync = promisify(execFile);
const liveWindow = { startSeconds: 3600, endSeconds: 5400 };
const maximumShortDurationSeconds = 180;

export function newFeedEntries(entries, lastSeenVideoId) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const lastSeenIndex = lastSeenVideoId
    ? entries.findIndex((entry) => entry.videoId === lastSeenVideoId)
    : -1;
  if (!lastSeenVideoId) return [];
  if (lastSeenIndex < 0) return [entries[0]];
  return entries.slice(0, lastSeenIndex).reverse();
}

export function isLikelyYouTubeShort(metadata) {
  const liveStatus = String(metadata?.live_status || "not_live");
  if (liveStatus !== "not_live") return false;
  const duration = Number(metadata?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > maximumShortDurationSeconds) {
    return false;
  }
  const fallbackFormat = Array.isArray(metadata?.formats)
    ? metadata.formats
        .filter(
          (format) =>
            String(format?.vcodec || "none") !== "none" &&
            Number(format?.width) > 0 &&
            Number(format?.height) > 0,
        )
        .sort(
          (left, right) =>
            Number(right.width) * Number(right.height) -
            Number(left.width) * Number(left.height),
        )[0]
    : null;
  const width = Number(metadata?.width || fallbackFormat?.width);
  const height = Number(metadata?.height || fallbackFormat?.height);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    return height >= width;
  }
  const aspectRatio = Number(metadata?.aspect_ratio);
  if (Number.isFinite(aspectRatio) && aspectRatio > 0) {
    return aspectRatio <= 1;
  }
  return [metadata?.webpage_url, metadata?.original_url]
    .some((value) => /youtube\.com\/shorts\//i.test(String(value || "")));
}

export function hasDownloadableMedia(metadata) {
  if (!Array.isArray(metadata?.formats)) return true;
  return metadata.formats.some((format) => {
    const videoCodec = String(format?.vcodec || "none");
    const audioCodec = String(format?.acodec || "none");
    return Boolean(format?.url) && (videoCodec !== "none" || audioCodec !== "none");
  });
}

export function planWatchlistEntry(metadata, nowSeconds = Date.now() / 1000, seed = "video") {
  const liveStatus = String(metadata?.live_status || "not_live");
  const duration = Number(metadata?.duration);
  const releaseTimestamp = Number(metadata?.release_timestamp || metadata?.timestamp);
  const elapsed = Number.isFinite(duration) && duration > 0
    ? duration
    : Number.isFinite(releaseTimestamp)
      ? Math.max(0, nowSeconds - releaseTimestamp)
      : 0;
  if (liveStatus === "is_upcoming") {
    return { action: "wait", message: "Scheduled livestream — waiting for it to begin." };
  }
  if (liveStatus === "is_live") {
    if (elapsed < liveWindow.endSeconds) {
      const remainingMinutes = Math.max(1, Math.ceil((liveWindow.endSeconds - elapsed) / 60));
      return {
        action: "wait",
        message: `Live now — the 1:00–1:30 window will be ready in about ${remainingMinutes} minutes.`,
      };
    }
    return {
      action: "process",
      downloadWindow: { ...liveWindow, liveFromStart: true },
    };
  }
  if (liveStatus === "post_live" || liveStatus === "was_live") {
    if (!hasDownloadableMedia(metadata)) {
      return {
        action: "wait",
        message: "Livestream replay is still processing — waiting for a downloadable video stream.",
      };
    }
    if (Number.isFinite(duration) && duration < liveWindow.endSeconds) {
      return { action: "skip", message: "Livestream ended before the 1:30 mark." };
    }
    return {
      action: "process",
      downloadWindow: { ...liveWindow, liveFromStart: false },
    };
  }
  if (isLikelyYouTubeShort(metadata)) {
    return {
      action: "skip",
      message: "YouTube Short ignored — AutoPilot only processes regular videos and livestreams.",
    };
  }
  return {
    action: "process",
    downloadWindow: selectRandomThirtyMinuteWindow(seed, duration),
  };
}

async function probeVideo(entry) {
  const args = buildWatchlistProbeArgs({
    videoId: entry.videoId,
    cookiesFile: ytdlpCookiesFile,
    browserProfile: youtubeBrowserProfile,
    jsRuntime: ytdlpJsRuntime,
  });
  const { stdout } = await execFileAsync(ytdlpPath, args, {
    encoding: "utf8",
    timeout: 90_000,
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(stdout);
}

export function buildWatchlistProbeArgs({
  videoId,
  cookiesFile,
  browserProfile,
  jsRuntime,
}) {
  return [
    "--no-playlist",
    "--skip-download",
    "--ignore-no-formats-error",
    "--dump-single-json",
    "--no-warnings",
    ...(jsRuntime ? ["--js-runtimes", jsRuntime] : []),
    ...(browserProfile
      ? ["--cookies-from-browser", `chromium:${browserProfile}`]
      : cookiesFile
        ? ["--cookies", cookiesFile]
        : []),
    "--",
    `https://www.youtube.com/watch?v=${videoId}`,
  ];
}

function assertConfiguration() {
  const missing = [];
  if (!serviceToken) missing.push("WATCHLIST_SERVICE_TOKEN");
  if (!sessionToken) missing.push("CLIPPILOT_SESSION_TOKEN");
  if (!baseUrl) missing.push("CLIPPILOT_PUBLIC_BASE_URL");
  if (missing.length) throw new Error(`Missing ${missing.join(", ")}.`);
}

async function appRequest(pathname, init = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      authorization: `Bearer ${serviceToken}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `ClipPilot returned ${response.status}.`);
  return payload;
}

async function updateChannel(id, update) {
  await appRequest("/api/watchlist/service", {
    method: "POST",
    body: JSON.stringify({ id, checkedAt: Date.now(), ...update }),
  });
}

async function createAnalysisJob(sourceId) {
  const response = await fetch(`${baseUrl}/api/jobs`, {
    method: "POST",
    headers: {
      cookie: `clippilot_session=${encodeURIComponent(sessionToken)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ sourceId }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `ClipPilot analysis retry returned ${response.status}.`);
  }
  return payload.job;
}

async function retryRenderJob(jobId) {
  const response = await fetch(
    `${baseUrl}/api/jobs/${encodeURIComponent(jobId)}/render`,
    {
      method: "POST",
      headers: {
        cookie: `clippilot_session=${encodeURIComponent(sessionToken)}`,
        "content-type": "application/json",
      },
    },
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `ClipPilot render retry returned ${response.status}.`);
  }
  return payload.render;
}

async function getAnalysisJob(jobId) {
  if (!jobId) return null;
  const response = await fetch(`${baseUrl}/api/jobs`, {
    headers: { cookie: `clippilot_session=${encodeURIComponent(sessionToken)}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `ClipPilot job lookup returned ${response.status}.`);
  }
  return (payload.jobs || []).find((job) => job.id === jobId) || null;
}

async function getLatestAnalysisForSource(sourceId) {
  if (!sourceId) return null;
  const response = await fetch(`${baseUrl}/api/jobs`, {
    headers: { cookie: `clippilot_session=${encodeURIComponent(sessionToken)}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `ClipPilot job lookup returned ${response.status}.`);
  }
  return (payload.jobs || []).find((job) => job.sourceId === sourceId) || null;
}

export function isTerminalTranscriptError(error) {
  return /(requires a supplied transcript or captions|longer transcript is required|transcript or captions (?:are|is) unavailable|did not provide.*captions|no transcript or captions)/i.test(
    error instanceof Error ? error.message : String(error),
  );
}

async function submitVideo(entry, downloadWindow = null) {
  const response = await fetch(`${baseUrl}/api/downloads`, {
    method: "POST",
    headers: {
      cookie: `clippilot_session=${encodeURIComponent(sessionToken)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      youtubeUrl: `https://www.youtube.com/watch?v=${entry.videoId}`,
      title: entry.title || "AutoPilot source",
      downloadWindow: downloadWindow || undefined,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 409) {
    if (payload.details?.code === "already_uploaded") {
      return { duplicate: true, payload, job: null };
    }
    if (
      payload.details?.code === "already_processing" &&
      payload.details?.downloadId
    ) {
      const job = await finishAutomaticJob(payload.details.downloadId);
      return { duplicate: true, payload, job };
    }
    const resumableDownloadId = payload.details?.canResumeAnalysis
      ? payload.details.downloadId
      : null;
    if (resumableDownloadId) {
      await createAnalysisJob(payload.details.sourceId);
      const job = await finishAutomaticJob(resumableDownloadId);
      return { duplicate: true, payload, job };
    }
    const existingJob = await getAnalysisJob(payload.details?.jobId);
    if (existingJob?.status === "failed" && isTerminalTranscriptError(existingJob.error)) {
      throw new Error(existingJob.error);
    }
    if (
      existingJob?.status === "completed" &&
      existingJob.render?.status === "failed" &&
      payload.details?.downloadId
    ) {
      await retryRenderJob(existingJob.id);
      const job = await finishAutomaticJob(payload.details.downloadId);
      return { duplicate: true, payload, job };
    }
    if (
      existingJob?.status === "failed" &&
      payload.details?.downloadId &&
      payload.details?.sourceId
    ) {
      await createAnalysisJob(payload.details.sourceId);
      const job = await finishAutomaticJob(payload.details.downloadId);
      return { duplicate: true, payload, job };
    }
    throw new Error(payload.error || "This automatic source is already pending.");
  }
  if (!response.ok) throw new Error(payload.error || `ClipPilot intake returned ${response.status}.`);
  const downloadId = payload.download?.id;
  if (!downloadId) throw new Error("ClipPilot intake did not return a download job.");
  if (payload.retryAnalysis) {
    const existingJob = await getLatestAnalysisForSource(payload.download.sourceId);
    if (existingJob?.status === "failed" && isTerminalTranscriptError(existingJob.error)) {
      throw new Error(existingJob.error);
    }
    await createAnalysisJob(payload.download.sourceId);
  }
  const job = await finishAutomaticJob(downloadId);
  return { duplicate: false, payload, job };
}

export async function finishAutomaticJob(
  downloadId,
  fetchImpl = fetch,
  sleep = (milliseconds) => new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds)),
  maxPolls = 1200,
) {
  for (let poll = 0; poll < maxPolls; poll += 1) {
    if (poll > 0) await sleep(3_000);
    const response = await fetchImpl(`${baseUrl}/api/downloads/${encodeURIComponent(downloadId)}`, {
      headers: { cookie: `clippilot_session=${encodeURIComponent(sessionToken)}` },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `Download status returned ${response.status}.`);
    const download = payload.download;
    if (download?.status === "failed") {
      throw new Error(download.error || "The automatic source download failed.");
    }
    if (download?.status !== "completed") continue;
    const analysisResponse = await fetchImpl(`${baseUrl}/api/jobs`, {
      headers: { cookie: `clippilot_session=${encodeURIComponent(sessionToken)}` },
    });
    const analysisPayload = await analysisResponse.json().catch(() => ({}));
    if (!analysisResponse.ok) {
      throw new Error(analysisPayload.error || `AI job status returned ${analysisResponse.status}.`);
    }
    const job = (analysisPayload.jobs || []).find(
      (item) =>
        item.sourceId === download.sourceId &&
        item.createdAt >= (download.updatedAt || 0) - 10_000,
    );
    if (!job) continue;
    if (job.status === "failed") throw new Error(job.error || "Automatic AI analysis failed.");
    if (job.status === "completed") {
      if (!job.render || job.render.status === "completed") return job;
      if (job.render.status === "failed") {
        throw new Error(job.render.error || "Automatic clip rendering failed.");
      }
    }
  }
  throw new Error("Automatic clip job timed out before rendering and upload completed.");
}

async function checkChannel(channel) {
  try {
    const response = await fetch(channelFeedUrl(channel.channelId));
    if (!response.ok) throw new Error(`YouTube feed returned ${response.status}.`);
    const feed = parseYouTubeFeed(await response.text());
    const pending = newFeedEntries(feed.entries, channel.lastSeenVideoId);
    let lastSeenVideoId = channel.lastSeenVideoId;
    let waitingMessage = null;
    for (const entry of pending) {
      const plan = planWatchlistEntry(
        await probeVideo(entry),
        Date.now() / 1000,
        entry.videoId,
      );
      if (plan.action === "wait") {
        waitingMessage = plan.message;
        break;
      }
      if (plan.action === "process") {
        try {
          await submitVideo(entry, plan.downloadWindow);
        } catch (error) {
          if (!isTerminalTranscriptError(error)) throw error;
          lastSeenVideoId = entry.videoId;
          await updateChannel(channel.id, {
            lastSeenVideoId,
            error: `Skipped "${entry.title || entry.videoId}": no transcript or captions were available for AI analysis.`,
          });
          continue;
        }
      }
      lastSeenVideoId = entry.videoId;
      await updateChannel(channel.id, {
        lastSeenVideoId,
        error: plan.action === "skip" ? plan.message : null,
      });
    }
    await updateChannel(channel.id, {
      lastSeenVideoId,
      error: waitingMessage,
    });
    return pending.length;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await updateChannel(channel.id, { error: message }).catch(() => undefined);
    console.error(`[watchlist] ${channel.title || channel.channelId}: ${message}`);
    throw error;
  }
}

let running = false;
let lastRunAt = null;
let lastError = null;
let nextRunAt = null;

export async function pollWatchlist() {
  if (running) return;
  running = true;
  lastError = null;
  try {
    const payload = await appRequest("/api/watchlist/service");
    const errors = await checkChannelsIndependently(payload.channels || []);
    if (errors.length) {
      lastError = errors.map((item) => `${item.title}: ${item.message}`).join(" | ");
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    console.error(`[watchlist] ${lastError}`);
  } finally {
    lastRunAt = Date.now();
    nextRunAt = lastRunAt + pollSeconds * 1000;
    running = false;
  }
}

export async function checkChannelsIndependently(channels, checker = checkChannel) {
  const errors = [];
  for (const channel of channels) {
    try {
      await checker(channel);
    } catch (error) {
      errors.push({
        id: channel.id,
        title: channel.title || channel.channelId || "YouTube channel",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return errors;
}

function main() {
  assertConfiguration();
  if (process.argv.includes("--check")) {
    console.log(`Watchlist monitor configured for ${baseUrl} every ${pollSeconds}s.`);
    return;
  }
  createServer((request, response) => {
    if (request.url === "/health") {
      response.writeHead(lastError ? 503 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: !lastError,
        running,
        pollSeconds,
        lastRunAt,
        nextRunAt,
        error: lastError,
      }));
      return;
    }
    response.writeHead(404).end();
  }).listen(port, "127.0.0.1", () => {
    console.log(`ClipPilot watchlist monitor listening on 127.0.0.1:${port}`);
    void pollWatchlist();
    setInterval(() => void pollWatchlist(), pollSeconds * 1000).unref();
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
