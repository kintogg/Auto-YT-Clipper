import { ensureDatabase, getD1, getMediaBucket } from "@/lib/server/db";
import { ApiError, apiErrorResponse } from "@/lib/server/http";
import { validateRenderServiceAuthorization } from "@/lib/server/render";

type InputRecord = {
  result_json: string | null;
  media_object_key: string | null;
  media_filename: string | null;
  media_content_type: string | null;
  transcript_object_key: string | null;
  transcript_filename: string | null;
  transcript_content_type: string | null;
};

function safeHeaderFilename(value: string | null, fallback: string): string {
  return (value || fallback).replaceAll(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    validateRenderServiceAuthorization(request);
    const { id } = await context.params;
    const kind = new URL(request.url).searchParams.get("kind");
    if (!new Set(["plan", "media", "captions"]).has(kind ?? "")) {
      throw new ApiError(400, "kind must be plan, media, or captions.");
    }
    await ensureDatabase();
    const input = await getD1()
      .prepare(
        `SELECT j.result_json, s.media_object_key, s.media_filename,
          s.media_content_type, t.object_key AS transcript_object_key,
          t.filename AS transcript_filename, t.content_type AS transcript_content_type
         FROM analysis_jobs j
         JOIN sources s ON s.id = j.source_id AND s.owner_id = j.owner_id
         LEFT JOIN source_transcripts t ON t.source_id = s.id AND t.owner_id = s.owner_id
         WHERE j.id = ? LIMIT 1`,
      )
      .bind(id)
      .first<InputRecord>();
    if (!input) throw new ApiError(404, "Job not found.");
    if (kind === "plan") {
      if (!input.result_json) throw new ApiError(409, "Clip plan is not ready.");
      return new Response(input.result_json, {
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    const objectKey =
      kind === "media" ? input.media_object_key : input.transcript_object_key;
    if (!objectKey) throw new ApiError(404, `${kind} artifact is unavailable.`);
    const object = await getMediaBucket().get(objectKey);
    if (!object) throw new ApiError(404, `${kind} artifact was not found.`);
    const headers = new Headers({
      "content-type":
        (kind === "media"
          ? input.media_content_type
          : input.transcript_content_type) || "application/octet-stream",
      "content-length": String(object.size),
      "cache-control": "no-store",
      "x-clippilot-filename": safeHeaderFilename(
        kind === "media" ? input.media_filename : input.transcript_filename,
        kind === "media" ? "source.mp4" : "source.vtt",
      ),
    });
    return new Response(object.body, { headers });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
