import { ensureDatabase, getD1 } from "@/lib/server/db";
import {
  ApiError,
  apiErrorResponse,
  json,
  requireApiUser,
} from "@/lib/server/http";
import { publicRenderState, type RenderColumns } from "@/lib/server/render";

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
        `SELECT j.id, j.source_id, s.source_url, j.status,
          j.transcript_source,
          COALESCE(j.ai_provider_v2, j.ai_provider) AS ai_provider,
          j.openrouter_model, j.usage_json, j.result_json, j.error_message,
          j.render_status, j.render_result_json, j.render_error_message,
          j.render_updated_at, j.created_at, j.updated_at
         FROM analysis_jobs j
         LEFT JOIN sources s ON s.id = j.source_id AND s.owner_id = j.owner_id
         WHERE j.id = ? AND j.owner_id = ? LIMIT 1`,
      )
      .bind(id, user.id)
      .first<RenderColumns & {
        id: string;
        source_id: string;
        source_url: string | null;
        status: string;
        transcript_source: string | null;
        ai_provider: string | null;
        openrouter_model: string | null;
        usage_json: string | null;
        result_json: string | null;
        error_message: string | null;
        created_at: number;
        updated_at: number;
      }>();
    if (!job) throw new ApiError(404, "Job not found.");
    return json({
      job: {
        id: job.id,
        sourceId: job.source_id,
        sourceUrl: job.source_url,
        status: job.status,
        transcriptSource: job.transcript_source,
        provider: job.ai_provider,
        model: job.openrouter_model,
        usage: job.usage_json ? JSON.parse(job.usage_json) : null,
        result: job.result_json ? JSON.parse(job.result_json) : null,
        error: job.error_message,
        render: publicRenderState(job),
        createdAt: job.created_at,
        updatedAt: job.updated_at,
      },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
