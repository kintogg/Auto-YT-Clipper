import {
  ApiError,
  apiErrorResponse,
  json,
  parseJson,
  requireApiUser,
} from "@/lib/server/http";
import {
  getAiSettings,
  modelForSettings,
  providerAvailabilityForClient,
  setAiSettings,
  type AiMode,
  type AiProvider,
} from "@/lib/server/providers";

export async function GET(request: Request) {
  try {
    const user = requireApiUser(request);
    const settings = await getAiSettings(user.id);
    return json({
      ...settings,
      model: modelForSettings(settings),
      available: await providerAvailabilityForClient(),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const user = requireApiUser(request);
    const body = await parseJson<{
      provider?: AiProvider;
      mode?: AiMode;
    }>(request);
    if (
      body.provider !== undefined &&
      body.provider !== "openrouter" &&
      body.provider !== "gemini" &&
      body.provider !== "codex"
    ) {
      throw new ApiError(
        400,
        "provider must be openrouter, gemini, or codex.",
      );
    }
    if (
      body.mode !== undefined &&
      body.mode !== "lite" &&
      body.mode !== "quality"
    ) {
      throw new ApiError(400, "mode must be lite or quality.");
    }
    if (!body.provider && !body.mode) {
      throw new ApiError(400, "Provide a provider or mode to update.");
    }
    const settings = await setAiSettings(user.id, body);
    const available = await providerAvailabilityForClient();
    const providerName =
      settings.provider === "gemini"
        ? "Gemini"
        : settings.provider === "codex"
          ? "Codex CLI"
          : "OpenRouter";
    return json({
      ...settings,
      model: modelForSettings(settings),
      available,
      ready: available[settings.provider],
      message: available[settings.provider]
        ? `${settings.mode === "lite" ? "Lite" : "Quality"} mode is ready for new ${providerName} jobs.`
        : settings.provider === "codex"
          ? "Codex CLI is selected, but its local service is not running, signed in, or configured."
          : `${providerName} is selected, but its server API key is not configured.`,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
