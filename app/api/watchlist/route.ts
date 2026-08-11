import { ensureDatabase, getD1 } from "@/lib/server/db";
import {
  ApiError,
  apiErrorResponse,
  json,
  parseJson,
  requireApiUser,
} from "@/lib/server/http";
import { resolveWatchlistChannel } from "@/lib/server/watchlist";

type WatchlistRecord = {
  id: string;
  channel_id: string;
  channel_title: string;
  enabled: number;
  last_seen_video_id: string | null;
  last_checked_at: number | null;
  last_error: string | null;
  created_at: number;
};

function publicChannel(record: WatchlistRecord) {
  return {
    id: record.id,
    channelId: record.channel_id,
    title: record.channel_title,
    enabled: Boolean(record.enabled),
    lastSeenVideoId: record.last_seen_video_id,
    lastCheckedAt: record.last_checked_at,
    error: record.last_error,
    createdAt: record.created_at,
  };
}

export async function GET(request: Request) {
  try {
    const user = requireApiUser(request);
    await ensureDatabase();
    const result = await getD1()
      .prepare(
        "SELECT * FROM channel_watchlist WHERE owner_id = ? ORDER BY created_at DESC",
      )
      .bind(user.id)
      .all<WatchlistRecord>();
    return json({ channels: result.results.map(publicChannel) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = requireApiUser(request);
    const body = await parseJson<{ channel?: string }>(request);
    const resolved = await resolveWatchlistChannel(body.channel);
    const now = Date.now();
    const id = crypto.randomUUID();
    await ensureDatabase();
    try {
      await getD1()
        .prepare(
          `INSERT INTO channel_watchlist (
            id, owner_id, channel_id, channel_title, enabled,
            last_seen_video_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .bind(
          id,
          user.id,
          resolved.channelId,
          resolved.channelTitle,
          resolved.latestVideoId,
          now,
          now,
        )
        .run();
    } catch (error) {
      if (String(error).toLowerCase().includes("unique")) {
        throw new ApiError(409, "That channel is already in AutoPilot.");
      }
      throw error;
    }
    const record = await getD1()
      .prepare("SELECT * FROM channel_watchlist WHERE id = ? AND owner_id = ?")
      .bind(id, user.id)
      .first<WatchlistRecord>();
    return json({ channel: publicChannel(record!) }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = requireApiUser(request);
    const body = await parseJson<{ id?: string; enabled?: boolean }>(request);
    const id = String(body.id ?? "");
    if (!id || typeof body.enabled !== "boolean") {
      throw new ApiError(400, "Channel id and enabled state are required.");
    }
    await ensureDatabase();
    const result = await getD1()
      .prepare(
        "UPDATE channel_watchlist SET enabled = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
      )
      .bind(body.enabled ? 1 : 0, Date.now(), id, user.id)
      .run();
    if (!result.meta.changes) throw new ApiError(404, "Channel not found.");
    const record = await getD1()
      .prepare("SELECT * FROM channel_watchlist WHERE id = ? AND owner_id = ?")
      .bind(id, user.id)
      .first<WatchlistRecord>();
    return json({ channel: publicChannel(record!) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = requireApiUser(request);
    const id = new URL(request.url).searchParams.get("id") ?? "";
    if (!id) throw new ApiError(400, "Channel id is required.");
    await ensureDatabase();
    const result = await getD1()
      .prepare("DELETE FROM channel_watchlist WHERE id = ? AND owner_id = ?")
      .bind(id, user.id)
      .run();
    if (!result.meta.changes) throw new ApiError(404, "Channel not found.");
    return json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
