import { ensureDatabase, getD1 } from "@/lib/server/db";
import { optionalEnv } from "@/lib/server/env";
import {
  ApiError,
  apiErrorResponse,
  json,
  requireApiUser,
} from "@/lib/server/http";
import {
  dispatchRender,
  publicRenderState,
  type RenderColumns,
} from "@/lib/server/render";

type Job = RenderColumns & {
  id: string;
  status: string;
  result_json: string | null;
};

async function findJob(id: string, ownerId: string): Promise<Job> {
  const job = await getD1()
    .prepare(
      `SELECT id, status, result_json, render_status, render_result_json,
        render_error_message, render_updated_at
       FROM analysis_jobs WHERE id = ? AND owner_id = ? LIMIT 1`,
    )
    .bind(id, ownerId)
    .first<Job>();
  if (!job) throw new ApiError(404, "Job not found.");
  return job;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = requireApiUser(request);
    const { id } = await context.params;
    await ensureDatabase();
    return json({ render: publicRenderState(await findJob(id, user.id)) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = requireApiUser(request);
    const { id } = await context.params;
    await ensureDatabase();
    const job = await findJob(id, user.id);
    if (job.status !== "completed" || !job.result_json) {
      throw new ApiError(409, "Analysis must complete before rendering.");
    }
    if (["queued", "rendering", "uploading"].includes(job.render_status ?? "")) {
      throw new ApiError(409, "This render job is already running.");
    }
    const queuedAt = Date.now();
    await getD1()
      .prepare(
        `UPDATE analysis_jobs SET render_status = 'queued',
          render_result_json = NULL, render_error_message = NULL,
          render_updated_at = ? WHERE id = ? AND owner_id = ?`,
      )
      .bind(queuedAt, id, user.id)
      .run();
    const callbackBaseUrl = (
      optionalEnv("CLIPPILOT_PUBLIC_BASE_URL") ?? new URL(request.url).origin
    ).replace(/\/$/, "");
    try {
      await dispatchRender({ jobId: id, callbackBaseUrl });
    } catch (error) {
      const message =
        error instanceof Error ? error.message.slice(0, 1000) : "Render dispatch failed.";
      const failedAt = Date.now();
      await getD1()
        .prepare(
          `UPDATE analysis_jobs SET render_status = 'failed',
            render_error_message = ?, render_updated_at = ?
           WHERE id = ? AND owner_id = ?`,
        )
        .bind(message, failedAt, id, user.id)
        .run();
      throw error;
    }
    return json(
      {
        render: {
          status: "queued",
          result: null,
          error: null,
          updatedAt: queuedAt,
        },
      },
      { status: 202 },
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}
