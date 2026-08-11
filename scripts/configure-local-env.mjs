#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const envPath = resolve(".env");
const examplePath = resolve(".env.example");

async function loadEnvironmentFile() {
  try {
    return await readFile(envPath, "utf8");
  } catch {
    await copyFile(examplePath, envPath);
    return readFile(envPath, "utf8");
  }
}

function parseEnvironment(source) {
  const values = new Map();
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (match) values.set(match[1], match[2]);
  }
  return values;
}

function setEnvironmentValue(source, key, value) {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, "m");
  return pattern.test(source)
    ? source.replace(pattern, line)
    : `${source.trimEnd()}\n${line}\n`;
}

function ensureSecret(values, key) {
  const existing = values.get(key)?.trim();
  return existing || randomBytes(32).toString("hex");
}

export async function configureLocalEnvironment() {
  let source = await loadEnvironmentFile();
  const values = parseEnvironment(source);
  const configuration = {
    ALLOW_LOCAL_DEV_AUTH: "true",
    CLIPPILOT_SESSION_TOKEN: ensureSecret(values, "CLIPPILOT_SESSION_TOKEN"),
    AI_PROVIDER_DEFAULT: "gemini",
    AI_MODE_DEFAULT: "lite",
    GEMINI_LITE_MODEL: "gemini-3.5-flash-lite",
    GEMINI_MODEL: "gemini-3.5-flash-lite",
    CODEX_CLI_SERVICE_URL: "http://127.0.0.1:4319",
    CODEX_CLI_SERVICE_TOKEN: ensureSecret(
      values,
      "CODEX_CLI_SERVICE_TOKEN",
    ),
    CODEX_CLI_SERVICE_PORT: "4319",
    CODEX_CLI_TIMEOUT_MS:
      values.get("CODEX_CLI_TIMEOUT_MS")?.trim() || "180000",
    CODEX_PATH: values.get("CODEX_PATH")?.trim() || "",
    YTDLP_SERVICE_URL: "http://127.0.0.1:4317",
    YTDLP_SERVICE_TOKEN: ensureSecret(values, "YTDLP_SERVICE_TOKEN"),
    YTDLP_MAX_BYTES: "250000000",
    YTDLP_DOWNLOAD_TIMEOUT_MS:
      values.get("YTDLP_DOWNLOAD_TIMEOUT_MS")?.trim() || "3600000",
    YTDLP_DOWNLOAD_STALL_MS:
      values.get("YTDLP_DOWNLOAD_STALL_MS")?.trim() || "600000",
    YTDLP_STALE_JOB_MS:
      values.get("YTDLP_STALE_JOB_MS")?.trim() || "4500000",
    YTDLP_REQUIRE_CAPTIONS:
      values.get("YTDLP_REQUIRE_CAPTIONS")?.trim() || "true",
    AUTO_RENDER_UPLOAD:
      values.get("AUTO_RENDER_UPLOAD")?.trim() || "false",
    RENDER_SERVICE_URL: "http://127.0.0.1:4320",
    RENDER_SERVICE_TOKEN: ensureSecret(values, "RENDER_SERVICE_TOKEN"),
    RENDER_SERVICE_PORT: "4320",
    RENDER_WORK_DIR:
      values.get("RENDER_WORK_DIR")?.trim() || "work/render-jobs",
    RENDER_MAX_CONCURRENT: "1",
    RENDER_MOMENT_LIMIT:
      values.get("RENDER_MOMENT_LIMIT")?.trim() || "1",
    RENDER_CAPTION_MODE:
      values.get("RENDER_CAPTION_MODE")?.trim() || "always",
    CAPTION_DETECTOR:
      values.get("CAPTION_DETECTOR")?.trim() || "codex",
    CAPTION_DETECTION_TIMEOUT_MS:
      values.get("CAPTION_DETECTION_TIMEOUT_MS")?.trim() || "180000",
    TREND_AUTOPILOT_SERVICE_URL: "http://127.0.0.1:4318",
    TREND_AUTOPILOT_SERVICE_TOKEN: ensureSecret(
      values,
      "TREND_AUTOPILOT_SERVICE_TOKEN",
    ),
    TREND_AUTOPILOT_PORT: "4318",
    WATCHLIST_SERVICE_URL: "http://127.0.0.1:4321",
    WATCHLIST_SERVICE_TOKEN: ensureSecret(
      values,
      "WATCHLIST_SERVICE_TOKEN",
    ),
    WATCHLIST_SERVICE_PORT: "4321",
    WATCHLIST_POLL_SECONDS:
      values.get("WATCHLIST_POLL_SECONDS")?.trim() || "300",
    YTDLP_PATH: values.get("YTDLP_PATH")?.trim() || "yt-dlp",
    YTDLP_COOKIES_FILE:
      values.get("YTDLP_COOKIES_FILE")?.trim() || "",
    YTDLP_USE_BROWSER_COOKIES:
      values.get("YTDLP_USE_BROWSER_COOKIES")?.trim() || "true",
    YTDLP_JS_RUNTIME:
      values.get("YTDLP_JS_RUNTIME")?.trim() || "node",
    FFMPEG_PATH: values.get("FFMPEG_PATH")?.trim() || "ffmpeg",
    YOUTUBE_PROFILE:
      values.get("YOUTUBE_PROFILE")?.trim() ||
      ".clippilot-youtube-profile",
  };

  for (const [key, value] of Object.entries(configuration)) {
    source = setEnvironmentValue(source, key, value);
  }

  const temporaryPath = `${envPath}.tmp`;
  await writeFile(temporaryPath, source, { encoding: "utf8", mode: 0o600 });
  await rename(temporaryPath, envPath);

  const configured = parseEnvironment(source);
  return {
    file: ".env",
    provider: configured.get("AI_PROVIDER_DEFAULT"),
    mode: configured.get("AI_MODE_DEFAULT"),
    geminiModel: configured.get("GEMINI_LITE_MODEL"),
    geminiKey: Boolean(configured.get("GEMINI_API_KEY")?.trim()),
    codexServiceToken: Boolean(
      configured.get("CODEX_CLI_SERVICE_TOKEN")?.trim(),
    ),
    downloaderToken: Boolean(
      configured.get("YTDLP_SERVICE_TOKEN")?.trim(),
    ),
    rendererToken: Boolean(
      configured.get("RENDER_SERVICE_TOKEN")?.trim(),
    ),
    trendToken: Boolean(
      configured.get("TREND_AUTOPILOT_SERVICE_TOKEN")?.trim(),
    ),
    watchlistToken: Boolean(
      configured.get("WATCHLIST_SERVICE_TOKEN")?.trim(),
    ),
    youtubeDataKey: Boolean(
      configured.get("YOUTUBE_DATA_API_KEY")?.trim(),
    ),
  };
}

async function main() {
  const result = await configureLocalEnvironment();
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
