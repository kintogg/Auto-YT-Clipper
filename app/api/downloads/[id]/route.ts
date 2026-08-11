import { ensureDatabase, getD1, getMediaBucket } from "@/lib/server/db";
import {
  ApiError,
  apiErrorResponse,
  json,
  requireApiUser,
} from "@/lib/server/http";
import {
  publicDownloadJob,
  type DownloadJobRecord,
} from "@/lib/server/ytdlp";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = requireApiUser(request);
    const { id } = await context.params;
    await ensureDatabase();
    const job = await getD1()
      .prepare(
        "SELECT * FROM download_jobs WHERE id = ? AND owner_id = ? LIMIT 1",
      )
      .bind(id, user.id)
      .first<DownloadJobRecord>();
    if (!job) throw new ApiError(404, "Download job not found.");
    return json({ download: publicDownloadJob(job) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = requireApiUser(request);
    const { id } = await context.params;
    await ensureDatabase();
    const db = getD1();
    const record = await db
      .prepare(
        `SELECT d.source_id, d.status, d.media_object_key, d.captions_object_key,
          s.media_object_key AS source_media_object_key,
          t.object_key AS transcript_object_key,
          (SELECT COUNT(*) FROM analysis_jobs j
            WHERE j.source_id = d.source_id AND j.owner_id = d.owner_id) AS analysis_count
         FROM download_jobs d
         JOIN sources s ON s.id = d.source_id AND s.owner_id = d.owner_id
         LEFT JOIN source_transcripts t
           ON t.source_id = d.source_id AND t.owner_id = d.owner_id
         WHERE d.id = ? AND d.owner_id = ? LIMIT 1`,
      )
      .bind(id, user.id)
      .first<{
        source_id: string;
        status: string;
        media_object_key: string | null;
        captions_object_key: string | null;
        source_media_object_key: string | null;
        transcript_object_key: string | null;
        analysis_count: number;
      }>();
    if (!record) throw new ApiError(404, "Download job not found.");
    if (["queued", "downloading", "uploading"].includes(record.status)) {
      throw new ApiError(409, "An active download must finish or fail before cleanup.");
    }
    if (Number(record.analysis_count) > 0) {
      throw new ApiError(409, "This source already has analysis history and cannot be cleaned here.");
    }
    const objectKeys = [
      record.media_object_key,
      record.captions_object_key,
      record.source_media_object_key,
      record.transcript_object_key,
    ].filter((value, index, values): value is string =>
      Boolean(value) && values.indexOf(value) === index,
    );
    if (objectKeys.length > 0) await getMediaBucket().delete(objectKeys);
    await db.batch([
      db
        .prepare("DELETE FROM source_transcripts WHERE source_id = ? AND owner_id = ?")
        .bind(record.source_id, user.id),
      db
        .prepare("DELETE FROM download_jobs WHERE id = ? AND owner_id = ?")
        .bind(id, user.id),
      db
        .prepare("DELETE FROM sources WHERE id = ? AND owner_id = ?")
        .bind(record.source_id, user.id),
    ]);
    return json({ deleted: true, downloadId: id, sourceId: record.source_id });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
