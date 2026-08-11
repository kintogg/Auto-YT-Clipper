import { createSrt, createVtt } from "@/lib/server/artifacts";
import { ensureDatabase, getD1 } from "@/lib/server/db";
import {
  ApiError,
  apiErrorResponse,
  requireApiUser,
} from "@/lib/server/http";
import type { ClipMoment } from "@/lib/server/openrouter";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = requireApiUser(request);
    const { id } = await context.params;
    const url = new URL(request.url);
    const format = url.searchParams.get("format") ?? "plan";
    const momentIndex = Number(url.searchParams.get("moment") ?? "0");
    await ensureDatabase();
    const job = await getD1()
      .prepare(
        "SELECT result_json FROM analysis_jobs WHERE id = ? AND owner_id = ? LIMIT 1",
      )
      .bind(id, user.id)
      .first<{ result_json: string | null }>();
    if (!job?.result_json) {
      throw new ApiError(404, "Completed clip-plan artifacts are not available.");
    }
    const plan = JSON.parse(job.result_json) as { moments: ClipMoment[] };
    if (format === "plan") {
      return new Response(JSON.stringify(plan, null, 2), {
        headers: {
          "cache-control": "no-store",
          "content-disposition": `attachment; filename="clippilot-${id}-plan.json"`,
          "content-type": "application/json; charset=utf-8",
        },
      });
    }
    const moment = plan.moments[momentIndex];
    if (!moment) throw new ApiError(404, "Clip moment not found.");
    if (format !== "srt" && format !== "vtt") {
      throw new ApiError(400, "format must be plan, srt, or vtt.");
    }
    const body = format === "srt" ? createSrt(moment) : createVtt(moment);
    return new Response(body, {
      headers: {
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="clip-${momentIndex + 1}.${format}"`,
        "content-type":
          format === "srt"
            ? "application/x-subrip; charset=utf-8"
            : "text/vtt; charset=utf-8",
      },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
