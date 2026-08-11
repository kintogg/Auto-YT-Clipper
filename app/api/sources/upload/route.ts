import { ensureDatabase, getD1, getMediaBucket } from "@/lib/server/db";
import { optionalEnv } from "@/lib/server/env";
import {
  ApiError,
  apiErrorResponse,
  json,
  requireApiUser,
} from "@/lib/server/http";
import {
  publicSource,
  personalSourceRecord,
  type SourceRecord,
} from "@/lib/server/sources";

const acceptedTypes = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
]);

export async function POST(request: Request) {
  try {
    const user = requireApiUser(request);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError(400, "Attach a local video or audio file.");
    }
    if (!acceptedTypes.has(file.type)) {
      throw new ApiError(
        415,
        "Supported uploads are MP4, MOV, WebM, MP3, and WAV.",
      );
    }
    const maxBytes = Number(optionalEnv("MAX_UPLOAD_BYTES") ?? 200_000_000);
    if (!Number.isFinite(maxBytes) || file.size > maxBytes) {
      throw new ApiError(
        413,
        `The upload exceeds the configured ${Math.round(maxBytes / 1_000_000)} MB limit.`,
      );
    }
    const title = String(form.get("title") ?? file.name).trim();
    const permission = personalSourceRecord();
    const id = crypto.randomUUID();
    const ownerKey = user.id.replace(/[^a-zA-Z0-9._-]/g, "_");
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const objectKey = `${ownerKey}/sources/${id}/${safeName}`;

    await getMediaBucket().put(objectKey, file.stream(), {
      httpMetadata: { contentType: file.type },
      customMetadata: {
        sourceId: id,
        workspace: "personal",
      },
    });

    const now = Date.now();
    await ensureDatabase();
    await getD1()
      .prepare(
        `INSERT INTO sources (
          id, owner_id, source_type, title, permission_basis, permission_note,
          media_object_key, media_filename, media_content_type, media_size_bytes,
          permission_recorded_at, created_at, updated_at
        ) VALUES (?, ?, 'uploaded_media', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        user.id,
        title.slice(0, 180),
        permission.basis,
        permission.note,
        objectKey,
        file.name.slice(0, 255),
        file.type,
        file.size,
        now,
        now,
        now,
      )
      .run();
    const source = await getD1()
      .prepare("SELECT * FROM sources WHERE id = ?")
      .bind(id)
      .first<SourceRecord>();
    return json({ source: publicSource(source!) }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
