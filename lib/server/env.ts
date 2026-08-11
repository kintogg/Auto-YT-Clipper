import { env } from "cloudflare:workers";

type ClipPilotEnv = {
  DB?: D1Database;
  MEDIA?: R2Bucket;
  AI_MODE_DEFAULT?: string;
  AI_PROVIDER_DEFAULT?: string;
  ALLOW_LOCAL_DEV_AUTH?: string;
  CLIPPILOT_ADMIN_PASSWORD_HASH?: string;
  CLIPPILOT_ADMIN_USERNAME?: string;
  CLIPPILOT_COOKIE_SECURE?: string;
  CLIPPILOT_SESSION_TOKEN?: string;
  CODEX_CLI_SERVICE_TOKEN?: string;
  CODEX_CLI_SERVICE_URL?: string;
  CODEX_LITE_MODEL?: string;
  CODEX_LITE_REASONING_EFFORT?: string;
  CODEX_MODEL?: string;
  CODEX_REASONING_EFFORT?: string;
  GEMINI_API_KEY?: string;
  GEMINI_LITE_MODEL?: string;
  GEMINI_MODEL?: string;
  MAX_UPLOAD_BYTES?: string;
  CLIPPILOT_PUBLIC_BASE_URL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_APP_NAME?: string;
  OPENROUTER_LITE_MODEL?: string;
  OPENROUTER_MODEL?: string;
  OPENROUTER_SITE_URL?: string;
  AUTO_RENDER_UPLOAD?: string;
  RENDER_SERVICE_TOKEN?: string;
  RENDER_SERVICE_URL?: string;
  TREND_AUTOPILOT_SERVICE_TOKEN?: string;
  TREND_AUTOPILOT_SERVICE_URL?: string;
  YOUTUBE_DATA_API_KEY?: string;
  YTDLP_MAX_BYTES?: string;
  YTDLP_SERVICE_TOKEN?: string;
  YTDLP_SERVICE_URL?: string;
  WATCHLIST_SERVICE_TOKEN?: string;
  WATCHLIST_SERVICE_URL?: string;
};

export function runtimeEnv(): ClipPilotEnv {
  return env as ClipPilotEnv;
}

export function optionalEnv(name: keyof ClipPilotEnv): string | undefined {
  const value = runtimeEnv()[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function requireEnv(name: keyof ClipPilotEnv): string {
  const value = optionalEnv(name);
  if (!value) {
    throw new ConfigurationError(`${name} is not configured.`);
  }
  return value;
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function backendReadiness() {
  const current = runtimeEnv();
  return {
    database: Boolean(current.DB),
    mediaStorage: Boolean(current.MEDIA),
    codexCli: Boolean(
      optionalEnv("CODEX_CLI_SERVICE_URL") &&
        optionalEnv("CODEX_CLI_SERVICE_TOKEN"),
    ),
    gemini: Boolean(optionalEnv("GEMINI_API_KEY")),
    openrouter: Boolean(optionalEnv("OPENROUTER_API_KEY")),
    ytDlp: Boolean(
      optionalEnv("YTDLP_SERVICE_URL") &&
        optionalEnv("YTDLP_SERVICE_TOKEN"),
    ),
    automaticRenderUpload: Boolean(
      /^(1|true|yes)$/i.test(optionalEnv("AUTO_RENDER_UPLOAD") ?? "") &&
        optionalEnv("RENDER_SERVICE_URL") &&
        optionalEnv("RENDER_SERVICE_TOKEN"),
    ),
    trendAutopilot: Boolean(
      optionalEnv("TREND_AUTOPILOT_SERVICE_URL") &&
        optionalEnv("TREND_AUTOPILOT_SERVICE_TOKEN"),
    ),
    youtubeDataApi: Boolean(optionalEnv("YOUTUBE_DATA_API_KEY")),
    watchlistAutopilot: Boolean(
      optionalEnv("WATCHLIST_SERVICE_URL") &&
        optionalEnv("WATCHLIST_SERVICE_TOKEN"),
    ),
  };
}
