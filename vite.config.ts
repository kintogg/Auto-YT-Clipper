import vinext from "vinext";
import { defineConfig, loadEnv } from "vite";
import hostingConfig from "./.openai/hosting.json" with { type: "json" };
import { sites } from "./build/sites-vite-plugin.ts";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

const serverVariableNames = [
  "AI_MODE_DEFAULT",
  "AI_PROVIDER_DEFAULT",
  "ALLOW_LOCAL_DEV_AUTH",
  "CLIPPILOT_ADMIN_PASSWORD_HASH",
  "CLIPPILOT_ADMIN_USERNAME",
  "CLIPPILOT_COOKIE_SECURE",
  "CLIPPILOT_PUBLIC_BASE_URL",
  "CLIPPILOT_SESSION_TOKEN",
  "CODEX_CLI_SERVICE_TOKEN",
  "CODEX_CLI_SERVICE_URL",
  "CODEX_LITE_MODEL",
  "CODEX_MODEL",
  "GEMINI_API_KEY",
  "GEMINI_LITE_MODEL",
  "GEMINI_MODEL",
  "MAX_UPLOAD_BYTES",
  "OPENROUTER_API_KEY",
  "OPENROUTER_APP_NAME",
  "OPENROUTER_LITE_MODEL",
  "OPENROUTER_MODEL",
  "OPENROUTER_SITE_URL",
  "AUTO_RENDER_UPLOAD",
  "RENDER_SERVICE_TOKEN",
  "RENDER_SERVICE_URL",
  "TREND_AUTOPILOT_SERVICE_TOKEN",
  "TREND_AUTOPILOT_SERVICE_URL",
  "YOUTUBE_DATA_API_KEY",
  "YTDLP_MAX_BYTES",
  "YTDLP_SERVICE_TOKEN",
  "YTDLP_SERVICE_URL",
  "WATCHLIST_SERVICE_TOKEN",
  "WATCHLIST_SERVICE_URL",
] as const;

export default defineConfig(async ({ mode }) => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  const fileEnvironment = loadEnv(mode, process.cwd(), "");
  const runtimeEnvironment = { ...fileEnvironment, ...process.env };
  const vars = Object.fromEntries(
    serverVariableNames.flatMap((name) =>
      runtimeEnvironment[name] === undefined
        ? []
        : [[name, runtimeEnvironment[name]]],
    ),
  );
  const localBindingConfig = {
    main: "./worker/index.ts",
    compatibility_flags: ["nodejs_compat"],
    vars,
    d1_databases: d1
      ? [
          {
            binding: d1,
            database_name: "site-creator-d1",
            database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
          },
        ]
      : [],
    r2_buckets: r2
      ? [
          {
            binding: r2,
            bucket_name: "site-creator-r2",
          },
        ]
      : [],
  };

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
    ],
  };
});
