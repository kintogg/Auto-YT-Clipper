import { optionalEnv, requireEnv } from "./env";
import { ApiError } from "./http";
import type { AiUsage, ClipAnalysis } from "./openrouter";

export async function codexServiceReady(): Promise<boolean> {
  const serviceUrl = optionalEnv("CODEX_CLI_SERVICE_URL");
  const serviceToken = optionalEnv("CODEX_CLI_SERVICE_TOKEN");
  if (!serviceUrl || !serviceToken) return false;
  try {
    const response = await fetch(new URL("/health", serviceUrl), {
      headers: { authorization: `Bearer ${serviceToken}` },
      signal: AbortSignal.timeout(1_500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function analyzeWithCodex(input: {
  videoTitle: string;
  transcript: string;
  model?: string;
  reasoningEffort?: string;
}): Promise<{ analysis: ClipAnalysis; model: string; usage: AiUsage | null }> {
  const serviceUrl = requireEnv("CODEX_CLI_SERVICE_URL");
  const serviceToken = requireEnv("CODEX_CLI_SERVICE_TOKEN");
  const transcript = input.transcript.trim().slice(0, 120_000);
  if (transcript.length < 80) {
    throw new ApiError(
      422,
      "Codex CLI analysis requires a supplied transcript or captions.",
    );
  }

  let response: Response;
  try {
    response = await fetch(new URL("/analyze", serviceUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${serviceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        title: input.videoTitle,
        transcript,
        model:
          input.model && input.model !== "Codex CLI default"
            ? input.model
            : undefined,
        reasoningEffort: input.reasoningEffort,
      }),
    });
  } catch {
    throw new ApiError(
      503,
      "The local Codex CLI service is unreachable. Start it with npm run codex:serve.",
    );
  }

  const payload = (await response.json().catch(() => null)) as
    | {
        analysis?: ClipAnalysis;
        model?: string;
        usage?: AiUsage | null;
        error?: string;
        details?: string;
      }
    | null;
  if (!response.ok) {
    throw new ApiError(
      response.status >= 500 ? 503 : response.status,
      payload?.error ?? "Codex CLI analysis failed.",
      payload?.details,
    );
  }
  if (
    !payload?.analysis ||
    typeof payload.analysis.summary !== "string" ||
    !Array.isArray(payload.analysis.moments)
  ) {
    throw new ApiError(502, "Codex CLI returned an unexpected result shape.");
  }
  return {
    analysis: payload.analysis,
    model: payload.model ?? optionalEnv("CODEX_MODEL") ?? "Codex CLI default",
    usage: payload.usage ?? null,
  };
}

export async function getCodexAuth(): Promise<unknown> {
  return codexAuthRequest("GET");
}

export async function startCodexDeviceAuth(): Promise<unknown> {
  return codexAuthRequest("POST");
}

async function codexAuthRequest(method: "GET" | "POST"): Promise<unknown> {
  const serviceUrl = requireEnv("CODEX_CLI_SERVICE_URL");
  const serviceToken = requireEnv("CODEX_CLI_SERVICE_TOKEN");
  let response: Response;
  try {
    response = await fetch(new URL("/auth/device", serviceUrl), {
      method,
      headers: { authorization: `Bearer ${serviceToken}` },
      signal: AbortSignal.timeout(method === "GET" ? 5_000 : 15_000),
    });
  } catch {
    throw new ApiError(503, "The local Codex CLI service is unreachable.");
  }
  const payload = (await response.json().catch(() => null)) as
    | { error?: string; details?: string }
    | null;
  if (!response.ok) {
    throw new ApiError(
      response.status >= 500 ? 503 : response.status,
      payload?.error ?? "Codex account action failed.",
      payload?.details,
    );
  }
  return payload;
}
