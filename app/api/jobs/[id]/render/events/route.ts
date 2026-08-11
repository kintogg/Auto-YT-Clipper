import { ensureDatabase, getD1 } from "@/lib/server/db";
import { ApiError, apiErrorResponse, json, parseJson } from "@/lib/server/http";
import {
  type RenderStatus,
  validateRenderServiceAuthorization,
} from "@/lib/server/render";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    validateRenderServiceAuthorization(request);
    const { id } = await context.params;
    const body = await parseJson<{ status?: RenderStatus; error?: string }>(request);
    if (!body.status || !["rendering", "uploading", "failed"].includes(body.status)) {
      throw new ApiError(400, "Invalid render status event.");
    }
    const error =
      body.status === "failed"
        ? String(body.error ?? "Render or upload failed.").slice(0, 1000)
        : null;
    await ensureDatabase();
    const result = await getD1()
      .prepare(
        `UPDATE analysis_jobs SET render_status = ?, render_error_message = ?,
          render_updated_at = ? WHERE id = ?`,
      )
      .bind(body.status, error, Date.now(), id)
      .run();
    if (!result.meta.changes) throw new ApiError(404, "Job not found.");
    return json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
