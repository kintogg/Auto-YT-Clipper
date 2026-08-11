import { getMediaBucket } from "./db";
import { optionalEnv, requireEnv } from "./env";
import { ApiError } from "./http";
import type { AiUsage, ClipAnalysis } from "./openrouter";

type MediaInput =
  | {
      kind: "uploaded";
      objectKey: string;
      filename: string;
      contentType: string;
      sizeBytes: number;
    }
  | {
      kind: "direct_url";
      url: string;
      contentType: string;
    };

const responseSchema = {
  type: "object",
  properties: {
    summary: { type: "string" },
    moments: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      items: {
        type: "object",
        properties: {
          startSeconds: { type: "number", minimum: 0 },
          endSeconds: { type: "number", minimum: 0 },
          title: { type: "string" },
          hook: { type: "string" },
          captionLines: {
            type: "array",
            minItems: 2,
            maxItems: 4,
            items: { type: "string" },
          },
          socialCaption: { type: "string" },
          hashtags: {
            type: "array",
            minItems: 3,
            maxItems: 6,
            items: { type: "string" },
          },
          rationale: { type: "string" },
          confidence: { type: "number", minimum: 0, maximum: 1 },
        },
        required: [
          "startSeconds",
          "endSeconds",
          "title",
          "hook",
          "captionLines",
          "socialCaption",
          "hashtags",
          "rationale",
          "confidence",
        ],
      },
    },
  },
  required: ["summary", "moments"],
} as const;

function analysisPrompt(title: string, hasMedia: boolean): string {
  return [
    "You are ClipPilot's editorial analyst.",
    "The user has attested that this source is owned, licensed, or explicitly permitted.",
    hasMedia
      ? "Analyze the supplied media directly, using its audio, visuals, and timing."
      : "Analyze only the supplied transcript and its timestamps when present.",
    "Identify 3-8 self-contained vertical clip moments, usually 20-60 seconds.",
    "Preserve context. Never invent quotes, visuals, or timestamps.",
    "Caption lines must be short, readable, and faithful to the source.",
    "For each moment, write a natural YouTube description under 300 characters and 3-6 relevant hashtags including #Shorts.",
    "Avoid spammy, misleading, or unrelated hashtags.",
    `Source title: ${title}`,
  ].join("\n");
}

async function uploadGeminiFile(input: Extract<MediaInput, { kind: "uploaded" }>) {
  const apiKey = requireEnv("GEMINI_API_KEY");
  const object = await getMediaBucket().get(input.objectKey);
  if (!object?.body) throw new ApiError(404, "Uploaded source media is unavailable.");

  const start = await fetch(
    "https://generativelanguage.googleapis.com/upload/v1beta/files",
    {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "x-goog-upload-protocol": "resumable",
        "x-goog-upload-command": "start",
        "x-goog-upload-header-content-length": String(input.sizeBytes),
        "x-goog-upload-header-content-type": input.contentType,
        "content-type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: input.filename } }),
    },
  );
  const uploadUrl = start.headers.get("x-goog-upload-url");
  if (!start.ok || !uploadUrl) {
    throw new ApiError(502, "Gemini rejected the media upload initialization.");
  }

  const upload = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "content-length": String(input.sizeBytes),
      "x-goog-upload-offset": "0",
      "x-goog-upload-command": "upload, finalize",
    },
    body: object.body,
  });
  if (!upload.ok) {
    throw new ApiError(502, "Gemini could not receive the uploaded media.");
  }
  const result = (await upload.json()) as {
    file?: { name: string; uri: string; mimeType?: string; state?: string };
  };
  if (!result.file?.name || !result.file.uri) {
    throw new ApiError(502, "Gemini returned incomplete file metadata.");
  }
  return result.file;
}

async function waitForGeminiFile(
  file: { name: string; uri: string; mimeType?: string; state?: string },
) {
  if (!file.state || file.state === "ACTIVE") return file;
  const apiKey = requireEnv("GEMINI_API_KEY");
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${file.name}`,
      { headers: { "x-goog-api-key": apiKey } },
    );
    if (!response.ok) continue;
    const current = (await response.json()) as typeof file;
    if (current.state === "ACTIVE") return current;
    if (current.state === "FAILED") {
      throw new ApiError(502, "Gemini could not process the uploaded media.");
    }
  }
  throw new ApiError(504, "Gemini media processing timed out. Try again shortly.");
}

async function deleteGeminiFile(name: string) {
  await fetch(`https://generativelanguage.googleapis.com/v1beta/${name}`, {
    method: "DELETE",
    headers: { "x-goog-api-key": requireEnv("GEMINI_API_KEY") },
  }).catch(() => undefined);
}

export async function analyzeWithGemini(input: {
  title: string;
  transcript?: string;
  media?: MediaInput;
  model?: string;
}): Promise<{ analysis: ClipAnalysis; model: string; usage: AiUsage | null }> {
  const apiKey = requireEnv("GEMINI_API_KEY");
  const model =
    input.model ?? optionalEnv("GEMINI_MODEL") ?? "gemini-3.6-flash";
  let uploadedName: string | undefined;

  try {
    const parts: Array<
      | { text: string }
      | { file_data: { mime_type: string; file_uri: string } }
    > = [];
    if (input.media?.kind === "uploaded") {
      const file = await waitForGeminiFile(await uploadGeminiFile(input.media));
      uploadedName = file.name;
      parts.push({
        file_data: {
          mime_type: file.mimeType ?? input.media.contentType,
          file_uri: file.uri,
        },
      });
    } else if (input.media?.kind === "direct_url") {
      parts.push({
        file_data: {
          mime_type: input.media.contentType,
          file_uri: input.media.url,
        },
      });
    }

    const transcript = input.transcript?.trim();
    if (!input.media && (!transcript || transcript.length < 80)) {
      throw new ApiError(
        422,
        "Gemini needs an uploaded media file, a direct accessible media URL, or a transcript.",
      );
    }
    parts.push({
      text: `${analysisPrompt(input.title, Boolean(input.media))}${
        transcript ? `\n\nTranscript/captions:\n${transcript.slice(0, 120_000)}` : ""
      }`,
    });

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "x-goog-api-key": apiKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: "application/json",
            responseJsonSchema: responseSchema,
          },
        }),
      },
    );
    if (!response.ok) {
      const details = await response.text();
      throw new ApiError(
        502,
        "Gemini analysis failed.",
        details.slice(0, 500),
      );
    }
    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        cachedContentTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
        totalTokenCount?: number;
      };
    };
    const content = payload.candidates?.[0]?.content?.parts
      ?.map((part) => part.text ?? "")
      .join("");
    if (!content) throw new ApiError(502, "Gemini returned an empty analysis.");
    const analysis = JSON.parse(content) as ClipAnalysis;
    if (!Array.isArray(analysis.moments) || typeof analysis.summary !== "string") {
      throw new ApiError(502, "Gemini returned an unexpected result shape.");
    }
    analysis.moments = analysis.moments
      .filter(
        (moment) =>
          Number.isFinite(moment.startSeconds) &&
          Number.isFinite(moment.endSeconds) &&
          moment.endSeconds > moment.startSeconds,
      )
      .slice(0, 8);
    const inputTokens = Math.max(
      0,
      Number(payload.usageMetadata?.promptTokenCount) || 0,
    );
    const cachedInputTokens = Math.max(
      0,
      Number(payload.usageMetadata?.cachedContentTokenCount) || 0,
    );
    const outputTokens = Math.max(
      0,
      Number(payload.usageMetadata?.candidatesTokenCount) || 0,
    );
    const reasoningOutputTokens = Math.max(
      0,
      Number(payload.usageMetadata?.thoughtsTokenCount) || 0,
    );
    return {
      analysis,
      model,
      usage: payload.usageMetadata
        ? {
            inputTokens,
            cachedInputTokens,
            outputTokens,
            reasoningOutputTokens,
            totalTokens:
              Math.max(
                0,
                Number(payload.usageMetadata.totalTokenCount) || 0,
              ) || inputTokens + outputTokens + reasoningOutputTokens,
          }
        : null,
    };
  } finally {
    if (uploadedName) await deleteGeminiFile(uploadedName);
  }
}
