function decodeXml(value) {
  return String(value)
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

export function normalizeChannelInput(value) {
  const input = String(value ?? "").trim();
  if (/^UC[A-Za-z0-9_-]{20,30}$/.test(input)) {
    return { type: "id", value: input };
  }
  const handle = input.match(/^@([A-Za-z0-9._-]{3,30})$/)?.[1];
  if (handle) return { type: "handle", value: `@${handle}` };
  try {
    const url = new URL(input);
    if (!/(^|\.)youtube\.com$/i.test(url.hostname)) throw new Error();
    const channelId = url.pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{20,30})/)?.[1];
    if (channelId) return { type: "id", value: channelId };
    const urlHandle = url.pathname.match(/^\/@([A-Za-z0-9._-]{3,30})/)?.[1];
    if (urlHandle) return { type: "handle", value: `@${urlHandle}` };
  } catch {
    // Report the same concise validation message below.
  }
  throw new Error("Enter a YouTube @handle, channel URL, or UC channel ID.");
}

export function channelFeedUrl(channelId) {
  if (!/^UC[A-Za-z0-9_-]{20,30}$/.test(String(channelId))) {
    throw new Error("Invalid YouTube channel ID.");
  }
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
}

export function parseYouTubeFeed(xml) {
  const source = String(xml);
  const feedTitle = decodeXml(
    source.match(/<feed[\s\S]*?<title>([\s\S]*?)<\/title>/i)?.[1] ?? "YouTube channel",
  ).trim();
  const entries = [...source.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].map(
    (match) => {
      const entry = match[1];
      return {
        videoId: entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i)?.[1]?.trim() ?? "",
        channelId: entry.match(/<yt:channelId>([^<]+)<\/yt:channelId>/i)?.[1]?.trim() ?? "",
        title: decodeXml(entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "Untitled video").trim(),
        publishedAt: entry.match(/<published>([^<]+)<\/published>/i)?.[1]?.trim() ?? null,
      };
    },
  );
  return { title: feedTitle, entries: entries.filter((entry) => entry.videoId) };
}
