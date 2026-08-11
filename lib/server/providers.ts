import { ensureDatabase, getD1 } from "./db";
import { analyzeWithCodex, codexServiceReady } from "./codex";
import { backendReadiness, optionalEnv } from "./env";
import { analyzeWithGemini } from "./gemini";
import { ApiError } from "./http";
import {
  analyzeTranscript,
  type AiUsage,
  type ClipAnalysis,
} from "./openrouter";
import type { SourceRecord } from "./sources";

export type AiProvider = "openrouter" | "gemini" | "codex";
export type AiMode = "lite" | "quality";
export type AiSettings = {
  provider: AiProvider;
  mode: AiMode;
};

function defaultSettings(): AiSettings {
  const configuredProvider = optionalEnv("AI_PROVIDER_DEFAULT");
  return {
    provider:
      configuredProvider === "gemini" || configuredProvider === "codex"
        ? configuredProvider
        : "openrouter",
    mode: optionalEnv("AI_MODE_DEFAULT") === "quality" ? "quality" : "lite",
  };
}

export async function getAiSettings(ownerId: string): Promise<AiSettings> {
  await ensureDatabase();
  const setting = await getD1()
    .prepare(
      `SELECT COALESCE(ai_provider_v2, ai_provider) AS ai_provider, ai_mode
       FROM app_settings WHERE owner_id = ? LIMIT 1`,
    )
    .bind(ownerId)
    .first<{ ai_provider: AiProvider; ai_mode: AiMode }>();
  const defaults = defaultSettings();
  return {
    provider: setting?.ai_provider ?? defaults.provider,
    mode: setting?.ai_mode ?? defaults.mode,
  };
}

export async function setAiSettings(
  ownerId: string,
  update: Partial<AiSettings>,
): Promise<AiSettings> {
  await ensureDatabase();
  const current = await getAiSettings(ownerId);
  const settings = { ...current, ...update };
  const legacyProvider =
    settings.provider === "codex" ? "openrouter" : settings.provider;
  const now = Date.now();
  await getD1()
    .prepare(
      `INSERT INTO app_settings (
         owner_id, ai_provider, ai_provider_v2, ai_mode, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_id) DO UPDATE SET
         ai_provider = excluded.ai_provider,
         ai_provider_v2 = excluded.ai_provider_v2,
         ai_mode = excluded.ai_mode,
         updated_at = excluded.updated_at`,
    )
    .bind(ownerId, legacyProvider, settings.provider, settings.mode, now, now)
    .run();
  return settings;
}

export function providerAvailability() {
  const readiness = backendReadiness();
  return {
    openrouter: readiness.openrouter,
    gemini: readiness.gemini,
    codex: readiness.codexCli,
  };
}

export async function providerAvailabilityForClient() {
  const available = providerAvailability();
  return {
    ...available,
    codex: available.codex ? await codexServiceReady() : false,
  };
}

export function modelForSettings(settings: AiSettings): string {
  if (settings.provider === "openrouter") {
    return settings.mode === "lite"
      ? optionalEnv("OPENROUTER_LITE_MODEL") ?? "qwen/qwen3-14b"
      : optionalEnv("OPENROUTER_MODEL") ?? "openai/gpt-4.1-mini";
  }
  if (settings.provider === "codex") {
    return settings.mode === "lite"
      ? optionalEnv("CODEX_LITE_MODEL") ??
          optionalEnv("CODEX_MODEL") ??
          "Codex CLI default"
      : optionalEnv("CODEX_MODEL") ?? "Codex CLI default";
  }
  return settings.mode === "lite"
    ? optionalEnv("GEMINI_LITE_MODEL") ?? "gemini-3.5-flash-lite"
    : optionalEnv("GEMINI_MODEL") ?? "gemini-3.6-flash";
}

function normalizeSocialMetadata(analysis: ClipAnalysis): ClipAnalysis {
  return {
    ...analysis,
    moments: analysis.moments.map((moment) => {
      const socialCaption =
        typeof moment.socialCaption === "string" &&
        moment.socialCaption.trim()
          ? moment.socialCaption.trim().slice(0, 300)
          : moment.hook || moment.title;
      const hashtags = Array.isArray(moment.hashtags)
        ? moment.hashtags
            .map((tag) => String(tag).trim().replace(/\s+/g, ""))
            .filter(Boolean)
            .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
            .filter((tag, index, tags) => tags.indexOf(tag) === index)
            .slice(0, 6)
        : [];
      if (!hashtags.some((tag) => tag.toLowerCase() === "#shorts")) {
        hashtags.unshift("#Shorts");
      }
      return { ...moment, socialCaption, hashtags: hashtags.slice(0, 6) };
    }),
  };
}

export async function analyzeWithProvider(input: {
  ownerId: string;
  source: SourceRecord;
  transcript?: string;
}): Promise<{
  analysis: ClipAnalysis;
  model: string;
  provider: AiProvider;
  usage: AiUsage | null;
}> {
  const settings = await getAiSettings(input.ownerId);
  const { provider } = settings;
  const model = modelForSettings(settings);
  const available = providerAvailability();
  if (!available[provider]) {
    const providerName =
      provider === "gemini"
        ? "Gemini"
        : provider === "codex"
          ? "Codex CLI"
          : "OpenRouter";
    throw new ApiError(
      503,
      provider === "codex"
        ? `${providerName} is selected but its local service is not configured.`
        : `${providerName} is selected but its API key is not configured.`,
    );
  }

  if (provider === "codex") {
    if (!input.transcript || input.transcript.trim().length < 80) {
      throw new ApiError(
        422,
        "Codex CLI analysis requires a supplied transcript or captions.",
      );
    }
    const result = await analyzeWithCodex({
      videoTitle: input.source.title,
      transcript: input.transcript,
      model,
      reasoningEffort:
        settings.mode === "lite"
          ? optionalEnv("CODEX_LITE_REASONING_EFFORT") ?? "low"
          : optionalEnv("CODEX_REASONING_EFFORT") ?? "medium",
    });
    return {
      ...result,
      analysis: normalizeSocialMetadata(result.analysis),
      provider,
    };
  }

  if (provider === "openrouter") {
    if (!input.transcript || input.transcript.trim().length < 80) {
      throw new ApiError(
        422,
        "OpenRouter analysis requires a supplied transcript or captions. Switch to Gemini for permitted uploaded-media analysis.",
      );
    }
    const result = await analyzeTranscript({
      videoTitle: input.source.title,
      transcript: input.transcript,
      model,
    });
    return {
      ...result,
      analysis: normalizeSocialMetadata(result.analysis),
      provider,
    };
  }

  const hasUsableTranscript = Boolean(
    input.transcript && input.transcript.trim().length >= 80,
  );
  const media =
    !hasUsableTranscript &&
    input.source.media_object_key &&
    input.source.media_filename &&
    input.source.media_content_type &&
    input.source.media_size_bytes
      ? {
          kind: "uploaded" as const,
          objectKey: input.source.media_object_key,
          filename: input.source.media_filename,
          contentType: input.source.media_content_type,
          sizeBytes: input.source.media_size_bytes,
        }
      : !hasUsableTranscript &&
          input.source.source_type === "direct_media_url" &&
          input.source.source_url &&
          input.source.media_content_type
        ? {
            kind: "direct_url" as const,
            url: input.source.source_url,
            contentType: input.source.media_content_type,
          }
        : undefined;
  const result = await analyzeWithGemini({
    title: input.source.title,
    transcript: input.transcript,
    media,
    model,
  });
  return {
    ...result,
    analysis: normalizeSocialMetadata(result.analysis),
    provider,
  };
}
