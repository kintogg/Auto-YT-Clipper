import { backendReadiness, optionalEnv } from "@/lib/server/env";
import { json, requireApiUser } from "@/lib/server/http";

export async function GET(request: Request) {
  const user = requireApiUser(request);
  const readiness = backendReadiness();
  return json({
    ok: true,
    authenticated: true,
    user: user.email,
    capabilities: {
      sourceRecords: readiness.database,
      mediaUploads: readiness.database && readiness.mediaStorage,
      openrouterAnalysis:
        readiness.database && readiness.mediaStorage && readiness.openrouter,
      geminiAnalysis:
        readiness.database && readiness.mediaStorage && readiness.gemini,
      codexCliAnalysis:
        readiness.database && readiness.mediaStorage && readiness.codexCli,
      ytDlpDownload:
        readiness.database && readiness.mediaStorage && readiness.ytDlp,
      automaticRenderUpload:
        readiness.database && readiness.mediaStorage && readiness.automaticRenderUpload,
      trendAutopilot: readiness.trendAutopilot,
      watchlistAutopilot: readiness.watchlistAutopilot,
    },
    configuration: {
      database: readiness.database,
      mediaStorage: readiness.mediaStorage,
      openrouter: readiness.openrouter,
      openrouterLiteModel:
        optionalEnv("OPENROUTER_LITE_MODEL") ?? "qwen/qwen3-14b",
      openrouterModel:
        optionalEnv("OPENROUTER_MODEL") ?? "openai/gpt-4.1-mini",
      gemini: readiness.gemini,
      geminiLiteModel:
        optionalEnv("GEMINI_LITE_MODEL") ?? "gemini-3.5-flash-lite",
      geminiModel: optionalEnv("GEMINI_MODEL") ?? "gemini-3.6-flash",
      codexCli: readiness.codexCli,
      codexLiteModel:
        optionalEnv("CODEX_LITE_MODEL") ??
        optionalEnv("CODEX_MODEL") ??
        "Codex CLI default",
      codexModel: optionalEnv("CODEX_MODEL") ?? "Codex CLI default",
      ytDlpService: readiness.ytDlp,
      trendAutopilotService: readiness.trendAutopilot,
      watchlistAutopilotService: readiness.watchlistAutopilot,
      youtubeDataApi: readiness.youtubeDataApi,
    },
    boundaries: {
      rightsGatedSingleUrlDownload: readiness.ytDlp,
      arbitraryThirdPartyDownload: false,
      youtubeOAuth: false,
      hostedPublishing: readiness.automaticRenderUpload,
      localTrendPublishing: readiness.trendAutopilot,
    },
  });
}
