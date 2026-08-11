import { ensureDatabase, getD1 } from "@/lib/server/db";
import {
  ApiError,
  apiErrorResponse,
  json,
  parseJson,
} from "@/lib/server/http";
import {
  type DownloadStatus,
  validateServiceAuthorization,
} from "@/lib/server/ytdlp";

const allowedStatuses: DownloadStatus[] = [
  "queued",
  "downloading",
  "uploading",
  "failed",
];

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    validateServiceAuthorization(request);
    const { id } = await context.params;
    const body = await parseJson<{
      status?: DownloadStatus;
      progressPercent?: number;
      error?: string;
    }>(request);
    if (!body.status || !allowedStatuses.includes(body.status)) {
      throw new ApiError(400, "Invalid download status event.");
    }
    const progress = Math.max(
      0,
      Math.min(100, Math.round(Number(body.progressPercent) || 0)),
    );
    const error =
      body.status === "failed"
        ? String(body.error ?? "yt-dlp download failed.").slice(0, 1000)
        : null;
    await ensureDatabase();
    const result = await getD1()
      .prepare(
        `UPDATE download_jobs SET status = ?, progress_percent = ?,
          error_message = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(body.status, progress, error, Date.now(), id)
      .run();
    if (!result.meta.changes) throw new ApiError(404, "Download job not found.");
    return json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
