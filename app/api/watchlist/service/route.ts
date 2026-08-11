import { ensureDatabase, getD1 } from "@/lib/server/db";
import { ApiError, apiErrorResponse, json, parseJson } from "@/lib/server/http";
import { validateWatchlistServiceAuthorization } from "@/lib/server/watchlist";

type ServiceRecord = {
  id: string;
  owner_id: string;
  channel_id: string;
  channel_title: string;
  last_seen_video_id: string | null;
};

export async function GET(request: Request) {
  try {
    validateWatchlistServiceAuthorization(request);
    await ensureDatabase();
    const result = await getD1()
      .prepare(
        `SELECT id, owner_id, channel_id, channel_title, last_seen_video_id
         FROM channel_watchlist WHERE enabled = 1 ORDER BY created_at ASC`,
      )
      .all<ServiceRecord>();
    return json({
      channels: result.results.map((record) => ({
        id: record.id,
        ownerId: record.owner_id,
        channelId: record.channel_id,
        title: record.channel_title,
        lastSeenVideoId: record.last_seen_video_id,
      })),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    validateWatchlistServiceAuthorization(request);
    const body = await parseJson<{
      id?: string;
      lastSeenVideoId?: string | null;
      checkedAt?: number;
      error?: string | null;
    }>(request);
    const id = String(body.id ?? "");
    if (!id) throw new ApiError(400, "Channel id is required.");
    const checkedAt = Number.isFinite(body.checkedAt) ? Number(body.checkedAt) : Date.now();
    const lastSeenVideoId = body.lastSeenVideoId === undefined
      ? undefined
      : String(body.lastSeenVideoId ?? "").slice(0, 32) || null;
    const errorMessage = body.error ? String(body.error).slice(0, 1000) : null;
    await ensureDatabase();
    const statement = lastSeenVideoId === undefined
      ? getD1().prepare(
          `UPDATE channel_watchlist SET last_checked_at = ?, last_error = ?, updated_at = ?
           WHERE id = ?`,
        ).bind(checkedAt, errorMessage, Date.now(), id)
      : getD1().prepare(
          `UPDATE channel_watchlist SET last_seen_video_id = ?, last_checked_at = ?,
           last_error = ?, updated_at = ? WHERE id = ?`,
        ).bind(lastSeenVideoId, checkedAt, errorMessage, Date.now(), id);
    const result = await statement.run();
    if (!result.meta.changes) throw new ApiError(404, "Channel not found.");
    return json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
