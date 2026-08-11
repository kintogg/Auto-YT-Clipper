import { optionalEnv, requireEnv } from "./env";
import { ApiError } from "./http";
import { channelFeedUrl, normalizeChannelInput, parseYouTubeFeed } from "../watchlist.mjs";

export function validateWatchlistServiceAuthorization(request: Request): void {
  const expected = requireEnv("WATCHLIST_SERVICE_TOKEN");
  const authorization = request.headers.get("authorization") ?? "";
  const actual = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expectedBytes = new TextEncoder().encode(expected);
  const actualBytes = new TextEncoder().encode(actual);
  let mismatch = expectedBytes.length ^ actualBytes.length;
  const length = Math.max(expectedBytes.length, actualBytes.length);
  for (let index = 0; index < length; index += 1) {
    mismatch |= (expectedBytes[index] ?? 0) ^ (actualBytes[index] ?? 0);
  }
  if (mismatch !== 0) throw new ApiError(401, "Invalid watchlist service token.");
}

async function youtubeJson(url: URL) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new ApiError(502, `YouTube channel lookup failed (${response.status}).`);
  }
  return response.json() as Promise<{
    items?: Array<{
      id?: string;
      snippet?: { title?: string };
    }>;
  }>;
}

export async function resolveWatchlistChannel(value: unknown) {
  const input = normalizeChannelInput(value);
  let channelId = input.type === "id" ? input.value : "";
  let channelTitle = channelId;
  const apiKey = optionalEnv("YOUTUBE_DATA_API_KEY");
  if (input.type === "handle") {
    if (!apiKey) {
      throw new ApiError(
        503,
        "Adding a channel by @handle needs YOUTUBE_DATA_API_KEY. You can add its UC channel ID without a key.",
      );
    }
    const url = new URL("https://www.googleapis.com/youtube/v3/channels");
    url.searchParams.set("part", "snippet");
    url.searchParams.set("forHandle", input.value);
    url.searchParams.set("key", apiKey);
    const item = (await youtubeJson(url)).items?.[0];
    if (!item?.id) throw new ApiError(404, "YouTube channel not found.");
    channelId = item.id;
    channelTitle = item.snippet?.title || input.value;
  }
  const feedResponse = await fetch(channelFeedUrl(channelId));
  if (!feedResponse.ok) {
    throw new ApiError(502, `YouTube upload feed failed (${feedResponse.status}).`);
  }
  const feed = parseYouTubeFeed(await feedResponse.text());
  return {
    channelId,
    channelTitle: feed.title || channelTitle,
    latestVideoId: feed.entries[0]?.videoId ?? null,
  };
}
