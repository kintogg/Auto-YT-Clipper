import { ensureDatabase, getD1 } from "@/lib/server/db";
import {
  ApiError,
  apiErrorResponse,
  json,
  parseJson,
  requireApiUser,
} from "@/lib/server/http";
import {
  publicSource,
  personalSourceRecord,
  type SourceRecord,
  validateSourceUrl,
} from "@/lib/server/sources";

export async function GET(request: Request) {
  try {
    const user = requireApiUser(request);
    await ensureDatabase();
    const result = await getD1()
      .prepare("SELECT * FROM sources WHERE owner_id = ? ORDER BY created_at DESC")
      .bind(user.id)
      .all<SourceRecord>();
    return json({ sources: result.results.map(publicSource) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = requireApiUser(request);
    const body = await parseJson<{
      sourceType?: "reference_url" | "direct_media_url";
      sourceUrl?: string;
      mediaContentType?: string;
      title?: string;
    }>(request);
    const sourceType = body.sourceType ?? "reference_url";
    if (!["reference_url", "direct_media_url"].includes(sourceType)) {
      throw new ApiError(
        400,
        "Use reference_url or direct_media_url for link intake. Upload local media through /api/sources/upload.",
      );
    }
    const sourceUrl = validateSourceUrl(body.sourceUrl);
    const mediaContentType =
      sourceType === "direct_media_url"
        ? String(body.mediaContentType ?? "").trim()
        : null;
    if (
      sourceType === "direct_media_url" &&
      !/^(video|audio)\/[a-zA-Z0-9.+-]+$/.test(mediaContentType ?? "")
    ) {
      throw new ApiError(
        400,
        "direct_media_url intake requires a video/* or audio/* mediaContentType.",
      );
    }
    const title = String(body.title ?? "").trim();
    if (title.length < 2) throw new ApiError(400, "Add a source title.");
    const permission = personalSourceRecord();
    const id = crypto.randomUUID();
    const now = Date.now();
    await ensureDatabase();
    await getD1()
      .prepare(
        `INSERT INTO sources (
          id, owner_id, source_type, source_url, title, permission_basis,
          permission_note, media_content_type, permission_recorded_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        user.id,
        sourceType,
        sourceUrl,
        title.slice(0, 180),
        permission.basis,
        permission.note,
        mediaContentType,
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
