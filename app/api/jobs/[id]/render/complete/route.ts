import { ensureDatabase, getD1 } from "@/lib/server/db";
import { cleanupSourceArtifacts } from "@/lib/server/media-cleanup";
import { ApiError, apiErrorResponse, json, parseJson } from "@/lib/server/http";
import { validateRenderServiceAuthorization } from "@/lib/server/render";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    validateRenderServiceAuthorization(request);
    const { id } = await context.params;
    const body = await parseJson<{ result?: unknown }>(request);
    if (!body.result || typeof body.result !== "object") {
      throw new ApiError(400, "A render result is required.");
    }
    const serialized = JSON.stringify(body.result);
    if (serialized.length > 100_000) {
      throw new ApiError(413, "Render result is too large.");
    }
    await ensureDatabase();
    const db = getD1();
    const job = await db
      .prepare("SELECT source_id, owner_id FROM analysis_jobs WHERE id = ? LIMIT 1")
      .bind(id)
      .first<{ source_id: string; owner_id: string }>();
    if (!job) throw new ApiError(404, "Job not found.");
    const result = await db
      .prepare(
        `UPDATE analysis_jobs SET render_status = 'completed',
          render_result_json = ?, render_error_message = NULL,
          render_updated_at = ? WHERE id = ?`,
      )
      .bind(serialized, Date.now(), id)
      .run();
    if (!result.meta.changes) throw new ApiError(404, "Job not found.");
    const cleanup = await cleanupSourceArtifacts(job.source_id, job.owner_id).catch(
      (error) => {
        console.error("[media-cleanup]", error);
        return null;
      },
    );
    return json({ ok: true, cleanup });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
