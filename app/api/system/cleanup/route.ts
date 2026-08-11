import { ensureDatabase, getD1 } from "@/lib/server/db";
import { apiErrorResponse, json } from "@/lib/server/http";
import { cleanupSourceArtifacts } from "@/lib/server/media-cleanup";
import { validateRenderServiceAuthorization } from "@/lib/server/render";

export async function POST(request: Request) {
  try {
    validateRenderServiceAuthorization(request);
    await ensureDatabase();
    const candidates = await getD1()
      .prepare(
        `SELECT DISTINCT s.id, s.owner_id
         FROM sources s
         WHERE s.media_object_key IS NOT NULL AND (
           EXISTS (
             SELECT 1 FROM analysis_jobs completed
             WHERE completed.source_id = s.id
               AND completed.owner_id = s.owner_id
               AND completed.render_status = 'completed'
           ) OR EXISTS (
             SELECT 1 FROM analysis_jobs failed
             WHERE failed.source_id = s.id
               AND failed.owner_id = s.owner_id
               AND failed.status = 'failed'
               AND (
                 lower(failed.error_message) LIKE '%transcript%'
                 OR lower(failed.error_message) LIKE '%captions%'
               )
           )
         )
         LIMIT 200`,
      )
      .all<{ id: string; owner_id: string }>();
    let deletedObjects = 0;
    let releasedBytes = 0;
    for (const candidate of candidates.results) {
      const cleanup = await cleanupSourceArtifacts(candidate.id, candidate.owner_id);
      deletedObjects += cleanup.deletedObjects;
      releasedBytes += cleanup.releasedBytes;
    }
    return json({
      cleanedSources: candidates.results.length,
      deletedObjects,
      releasedBytes,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
