import { optionalEnv, requireEnv } from "./env";
import { ApiError } from "./http";

export type ClipMoment = {
  startSeconds: number;
  endSeconds: number;
  title: string;
  hook: string;
  captionLines: string[];
  socialCaption: string;
  hashtags: string[];
  rationale: string;
  confidence: number;
};

export type ClipAnalysis = {
  summary: string;
  moments: ClipMoment[];
};

export type AiUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
};

export async function analyzeTranscript(input: {
  videoTitle: string;
  transcript: string;
  model?: string;
}): Promise<{ analysis: ClipAnalysis; model: string; usage: AiUsage | null }> {
  const apiKey = requireEnv("OPENROUTER_API_KEY");
  const model =
    input.model ?? optionalEnv("OPENROUTER_MODEL") ?? "openai/gpt-4.1-mini";
  const transcript = input.transcript.trim().slice(0, 120_000);
  if (transcript.length < 80) {
    throw new ApiError(422, "A longer transcript is required for useful analysis.");
  }

  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      ...(optionalEnv("OPENROUTER_SITE_URL")
        ? { "HTTP-Referer": optionalEnv("OPENROUTER_SITE_URL")! }
        : {}),
      "X-Title": optionalEnv("OPENROUTER_APP_NAME") ?? "ClipPilot",
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are ClipPilot's editorial analyst for a private YouTube Shorts workflow. Analyze only the supplied transcript. Return strict JSON with: summary (string) and moments (array of 3-8 objects). Each moment must contain startSeconds, endSeconds, title, hook, captionLines (2-4 short on-video subtitle strings), socialCaption (a natural YouTube description under 300 characters), hashtags (3-6 relevant strings beginning with #, including #Shorts), rationale, confidence (0-1). Prefer self-contained 20-60 second moments, preserve context, avoid spammy or unrelated tags, and never invent quotes or timestamps beyond the transcript.",
        },
        {
          role: "user",
          content: `Video title: ${input.videoTitle}\n\nTranscript:\n${transcript}`,
        },
      ],
    }),
  });

  if (!response.ok) {
    const details = await response.text();
    throw new ApiError(
      502,
      "OpenRouter analysis failed.",
      details.slice(0, 500),
    );
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new ApiError(502, "OpenRouter returned an empty analysis.");

  let parsed: ClipAnalysis;
  try {
    parsed = JSON.parse(content.replace(/^```json\s*|\s*```$/g, "")) as ClipAnalysis;
  } catch {
    throw new ApiError(502, "OpenRouter returned invalid JSON.");
  }
  if (!Array.isArray(parsed.moments) || typeof parsed.summary !== "string") {
    throw new ApiError(502, "OpenRouter returned an unexpected result shape.");
  }

  parsed.moments = parsed.moments
    .filter(
      (moment) =>
        Number.isFinite(moment.startSeconds) &&
        Number.isFinite(moment.endSeconds) &&
        moment.endSeconds > moment.startSeconds,
    )
    .slice(0, 8);
  const inputTokens = Math.max(0, Number(payload.usage?.prompt_tokens) || 0);
  const outputTokens = Math.max(0, Number(payload.usage?.completion_tokens) || 0);
  return {
    analysis: parsed,
    model,
    usage: payload.usage
      ? {
          inputTokens,
          cachedInputTokens: 0,
          outputTokens,
          reasoningOutputTokens: 0,
          totalTokens:
            Math.max(0, Number(payload.usage.total_tokens) || 0) ||
            inputTokens + outputTokens,
        }
      : null,
  };
}
