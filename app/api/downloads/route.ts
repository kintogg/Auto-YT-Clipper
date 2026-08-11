import { ensureDatabase, getD1 } from "@/lib/server/db";
import { optionalEnv } from "@/lib/server/env";
import {
  ApiError,
  apiErrorResponse,
  json,
  parseJson,
  requireApiUser,
} from "@/lib/server/http";
import { personalSourceRecord } from "@/lib/server/sources";
import { isTerminalTranscriptFailure } from "@/lib/server/media-cleanup";
import {
  dispatchDownload,
  publicDownloadJob,
  type DownloadJobRecord,
  validateSingleYouTubeUrl,
} from "@/lib/server/ytdlp";

export async function GET(request: Request) {
  try {
    const user = requireApiUser(request);
    await ensureDatabase();
    const result = await getD1()
      .prepare(
        "SELECT * FROM download_jobs WHERE owner_id = ? ORDER BY created_at DESC LIMIT 50",
      )
      .bind(user.id)
      .all<DownloadJobRecord>();
    return json({ downloads: result.results.map(publicDownloadJob) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  let downloadJob: DownloadJobRecord | null = null;
  try {
    const user = requireApiUser(request);
    const body = await parseJson<{
      youtubeUrl?: string;
      title?: string;
      downloadWindow?: {
        startSeconds?: number;
        endSeconds?: number;
        liveFromStart?: boolean;
      };
    }>(request);
    const permission = personalSourceRecord();
    const sourceUrl = validateSingleYouTubeUrl(body.youtubeUrl);
    const title = String(body.title ?? "YouTube source").trim().slice(0, 180);
    const sourceId = crypto.randomUUID();
    const jobId = crypto.randomUUID();
    const now = Date.now();
    const callbackBaseUrl = (
      optionalEnv("CLIPPILOT_PUBLIC_BASE_URL") ?? new URL(request.url).origin
    ).replace(/\/$/, "");
    const startSeconds = Number(body.downloadWindow?.startSeconds);
    const endSeconds = Number(body.downloadWindow?.endSeconds);
    const downloadWindow = body.downloadWindow
      ? {
          startSeconds,
          endSeconds,
          liveFromStart: Boolean(body.downloadWindow.liveFromStart),
        }
      : undefined;
    if (
      downloadWindow &&
      (!Number.isInteger(startSeconds) ||
        !Number.isInteger(endSeconds) ||
        startSeconds < 0 ||
        endSeconds <= startSeconds ||
        endSeconds - startSeconds > 1800)
    ) {
      throw new ApiError(400, "The requested clip window must be 30 minutes or less.");
    }
    await ensureDatabase();
    const db = getD1();
    const existing = await db
      .prepare(
        `SELECT s.id AS source_id, d.id AS download_id, d.status AS download_status,
          d.updated_at AS download_updated_at, d.media_object_key,
          d.captions_object_key, j.id AS analysis_job_id,
          j.status AS analysis_status, j.error_message AS analysis_error,
          j.render_status, j.render_result_json
         FROM sources s
         LEFT JOIN download_jobs d ON d.source_id = s.id AND d.owner_id = s.owner_id
         LEFT JOIN analysis_jobs j ON j.source_id = s.id AND j.owner_id = s.owner_id
         WHERE s.owner_id = ? AND s.source_url = ?
         ORDER BY COALESCE(j.updated_at, d.updated_at, s.updated_at) DESC
         LIMIT 1`,
      )
      .bind(user.id, sourceUrl)
      .first<{
        source_id: string;
        download_id: string | null;
        download_status: string | null;
        download_updated_at: number | null;
        media_object_key: string | null;
        captions_object_key: string | null;
        analysis_job_id: string | null;
        analysis_status: string | null;
        analysis_error: string | null;
        render_status: string | null;
        render_result_json: string | null;
      }>();
    if (existing) {
      const staleAfterMs = Math.max(
        15 * 60_000,
        Number(optionalEnv("YTDLP_STALE_JOB_MS") ?? 75 * 60_000),
      );
      if (
        ["queued", "downloading", "uploading"].includes(
          existing.download_status ?? "",
        ) &&
        Number(existing.download_updated_at) < now - staleAfterMs &&
        existing.download_id
      ) {
        await db
          .prepare(
            `UPDATE download_jobs SET status = 'failed',
              error_message = 'Recovered stale downloader job; retrying.',
              updated_at = ? WHERE id = ?`,
          )
          .bind(now, existing.download_id)
          .run();
        existing.download_status = "failed";
      }
      const terminalAnalysisFailure =
        existing.analysis_status === "failed" &&
        isTerminalTranscriptFailure(existing.analysis_error);
      if (
        existing.download_status === "failed" &&
        (!existing.analysis_job_id || terminalAnalysisFailure) &&
        existing.download_id
      ) {
        await db
          .prepare(
            `UPDATE download_jobs SET status = 'queued', progress_percent = 0,
              error_message = NULL, updated_at = ? WHERE id = ?`,
          )
          .bind(now, existing.download_id)
          .run();
        downloadJob = await db
          .prepare("SELECT * FROM download_jobs WHERE id = ?")
          .bind(existing.download_id)
          .first<DownloadJobRecord>();
        await dispatchDownload({
          jobId: existing.download_id,
          sourceUrl,
          callbackBaseUrl,
          downloadWindow,
          randomThirtyMinuteWindow: true,
        });
        return json({ download: publicDownloadJob(downloadJob!) }, { status: 202 });
      }
      if (
        existing.download_status === "completed" &&
        existing.analysis_status === "failed" &&
        !terminalAnalysisFailure &&
        existing.download_id
      ) {
        downloadJob = await db
          .prepare("SELECT * FROM download_jobs WHERE id = ?")
          .bind(existing.download_id)
          .first<DownloadJobRecord>();
        return json(
          {
            download: publicDownloadJob(downloadJob!),
            retryAnalysis: true,
          },
          { status: 202 },
        );
      }
      if (existing.render_status === "completed") {
        const renderResult = existing.render_result_json
          ? (JSON.parse(existing.render_result_json) as {
              uploads?: Array<{ videoUrl?: string | null }>;
            })
          : null;
        const videoUrl = renderResult?.uploads?.find((item) => item.videoUrl)?.videoUrl;
        throw new ApiError(
          409,
          `This video was already clipped and uploaded${videoUrl ? `: ${videoUrl}` : "."}`,
          { code: "already_uploaded", jobId: existing.analysis_job_id, videoUrl },
        );
      }
      const active =
        ["queued", "downloading", "uploading"].includes(existing.download_status ?? "") ||
        ["queued", "processing"].includes(existing.analysis_status ?? "") ||
        ["queued", "rendering", "uploading"].includes(existing.render_status ?? "");
      throw new ApiError(
        409,
        active
          ? "This video is already being clipped. Open Jobs to see its progress."
          : "This video was already submitted. Open Jobs to review its result.",
        {
          code: active ? "already_processing" : "already_submitted",
          jobId: existing.analysis_job_id,
          downloadId: existing.download_id,
          sourceId: existing.source_id,
          canResumeAnalysis:
            existing.download_status === "completed" &&
            Boolean(existing.media_object_key) &&
            !existing.analysis_job_id &&
            Boolean(existing.download_id),
        },
      );
    }
    try {
      await db.batch([
      db
        .prepare(
          `INSERT INTO sources (
            id, owner_id, source_type, source_url, dedupe_key, title, permission_basis,
            permission_note, permission_recorded_at, created_at, updated_at
          ) VALUES (?, ?, 'reference_url', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          sourceId,
          user.id,
          sourceUrl,
          sourceUrl,
          title || "YouTube source",
          permission.basis,
          permission.note,
          now,
          now,
          now,
        ),
      db
        .prepare(
          `INSERT INTO download_jobs (
            id, owner_id, source_id, source_url, status, progress_percent,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'queued', 0, ?, ?)`,
        )
        .bind(jobId, user.id, sourceId, sourceUrl, now, now),
      ]);
    } catch (error) {
      if (String(error).toLowerCase().includes("unique")) {
        throw new ApiError(409, "This video was already submitted.", {
          code: "already_submitted",
        });
      }
      throw error;
    }
    downloadJob = await db
      .prepare("SELECT * FROM download_jobs WHERE id = ?")
      .bind(jobId)
      .first<DownloadJobRecord>();

    await dispatchDownload({
      jobId,
      sourceUrl,
      callbackBaseUrl,
      downloadWindow,
      randomThirtyMinuteWindow: true,
    });
    return json(
      { download: publicDownloadJob(downloadJob!) },
      { status: 202 },
    );
  } catch (error) {
    if (downloadJob) {
      const message =
        error instanceof Error ? error.message.slice(0, 1000) : "Dispatch failed.";
      await getD1()
        .prepare(
          `UPDATE download_jobs SET status = 'failed', error_message = ?,
            updated_at = ? WHERE id = ?`,
        )
        .bind(message, Date.now(), downloadJob.id)
        .run()
        .catch(() => undefined);
    }
    return apiErrorResponse(error);
  }
}
