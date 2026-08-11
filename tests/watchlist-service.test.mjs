import assert from "node:assert/strict";
import test from "node:test";

import {
  channelFeedUrl,
  normalizeChannelInput,
  parseYouTubeFeed,
} from "../lib/watchlist.mjs";
import {
  buildWatchlistProbeArgs,
  checkChannelsIndependently,
  finishAutomaticJob,
  isTerminalTranscriptError,
  hasDownloadableMedia,
  isLikelyYouTubeShort,
  newFeedEntries,
  planWatchlistEntry,
} from "../services/watchlist/server.mjs";

test("captionless AI failures are terminal for an automatic source", () => {
  assert.equal(
    isTerminalTranscriptError(
      new Error("Codex CLI analysis requires a supplied transcript or captions."),
    ),
    true,
  );
  assert.equal(isTerminalTranscriptError(new Error("Renderer is busy.")), false);
  assert.equal(
    isTerminalTranscriptError(
      new Error("YouTube did not provide English captions for this source."),
    ),
    true,
  );
});

const channelId = "UCabcdefghijklmnopqrstuv";

test("normalizes channel IDs, URLs, and handles", () => {
  assert.deepEqual(normalizeChannelInput(channelId), { type: "id", value: channelId });
  assert.deepEqual(normalizeChannelInput(`https://youtube.com/channel/${channelId}`), { type: "id", value: channelId });
  assert.deepEqual(normalizeChannelInput("@Example.Creator"), { type: "handle", value: "@Example.Creator" });
  assert.equal(channelFeedUrl(channelId), `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`);
});

test("a livestream waits for 1:30 then processes only 1:00–1:30 once", () => {
  assert.deepEqual(planWatchlistEntry({ live_status: "is_live", duration: 3599 }), {
    action: "wait",
    message: "Live now — the 1:00–1:30 window will be ready in about 31 minutes.",
  });
  assert.deepEqual(planWatchlistEntry({ live_status: "is_live", duration: 5400 }), {
    action: "process",
    downloadWindow: { startSeconds: 3600, endSeconds: 5400, liveFromStart: true },
  });
  assert.deepEqual(planWatchlistEntry({ live_status: "was_live", duration: 7200 }), {
    action: "process",
    downloadWindow: { startSeconds: 3600, endSeconds: 5400, liveFromStart: false },
  });
  assert.equal(planWatchlistEntry({ live_status: "not_live", duration: 600 }).downloadWindow, null);
  const longVideo = planWatchlistEntry(
    { live_status: "not_live", duration: 4 * 60 * 60 },
    0,
    "stable-video-id",
  );
  assert.equal(longVideo.action, "process");
  assert.equal(longVideo.downloadWindow.endSeconds - longVideo.downloadWindow.startSeconds, 1800);
});

test("AutoPilot skips Shorts but keeps regular videos and livestreams", () => {
  const short = { live_status: "not_live", duration: 58, width: 1080, height: 1920 };
  assert.equal(isLikelyYouTubeShort(short), true);
  assert.equal(
    isLikelyYouTubeShort({
      live_status: "not_live",
      duration: 13,
      formats: [
        { url: "https://example.test/video", vcodec: "avc1", width: 1080, height: 1920 },
      ],
    }),
    true,
  );
  assert.deepEqual(planWatchlistEntry(short), {
    action: "skip",
    message: "YouTube Short ignored — AutoPilot only processes regular videos and livestreams.",
  });
  assert.equal(
    isLikelyYouTubeShort({ live_status: "not_live", duration: 58, width: 1920, height: 1080 }),
    false,
  );
  assert.equal(
    isLikelyYouTubeShort({ live_status: "not_live", duration: 181, width: 1080, height: 1920 }),
    false,
  );
  assert.equal(
    isLikelyYouTubeShort({ live_status: "is_live", duration: 90, width: 1080, height: 1920 }),
    false,
  );
});

test("AutoPilot probes with the signed-in VPS browser profile", () => {
  const args = buildWatchlistProbeArgs({
    videoId: "video-123",
    cookiesFile: "/secure/stale.cookies.txt",
    browserProfile: "/secure/youtube-profile",
    jsRuntime: "node:/usr/bin/node",
  });
  assert.equal(
    args[args.indexOf("--cookies-from-browser") + 1],
    "chromium:/secure/youtube-profile",
  );
  assert.equal(args.includes("--cookies"), false);
  assert.ok(args.includes("--ignore-no-formats-error"));
  assert.equal(args.at(-1), "https://www.youtube.com/watch?v=video-123");
});

test("an unavailable replay waits without blocking other watched channels", async () => {
  const replay = {
    live_status: "was_live",
    duration: 18_713,
    formats: [{ url: "https://example.test/storyboard", vcodec: "none", acodec: "none" }],
  };
  assert.equal(hasDownloadableMedia(replay), false);
  assert.deepEqual(planWatchlistEntry(replay), {
    action: "wait",
    message: "Livestream replay is still processing — waiting for a downloadable video stream.",
  });

  const checked = [];
  const errors = await checkChannelsIndependently(
    [{ id: "one", title: "Broken" }, { id: "two", title: "Healthy" }],
    async (channel) => {
      checked.push(channel.id);
      if (channel.id === "one") throw new Error("Unavailable replay");
    },
  );
  assert.deepEqual(checked, ["one", "two"]);
  assert.deepEqual(errors, [{ id: "one", title: "Broken", message: "Unavailable replay" }]);
});

test("parses the official YouTube upload feed", () => {
  const feed = parseYouTubeFeed(`<?xml version="1.0"?>
    <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <title>Example &amp; Co</title>
      <entry><yt:videoId>newVideo123</yt:videoId><yt:channelId>${channelId}</yt:channelId><title>New &amp; useful</title><published>2026-07-31T01:00:00Z</published></entry>
    </feed>`);
  assert.equal(feed.title, "Example & Co");
  assert.deepEqual(feed.entries[0], {
    videoId: "newVideo123",
    channelId,
    title: "New & useful",
    publishedAt: "2026-07-31T01:00:00Z",
  });
});

test("queues unseen uploads oldest first without importing a backlog", () => {
  const entries = [
    { videoId: "newest" },
    { videoId: "middle" },
    { videoId: "seen" },
    { videoId: "old" },
  ];
  assert.deepEqual(newFeedEntries(entries, "seen").map((item) => item.videoId), ["middle", "newest"]);
  assert.deepEqual(newFeedEntries(entries, null), []);
  assert.deepEqual(newFeedEntries(entries, "missing").map((item) => item.videoId), ["newest"]);
});

test("waits for server-started AI analysis after a background download", async () => {
  const requests = [];
  let jobChecks = 0;
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.endsWith("/api/downloads/download-1")) {
      return Response.json({
        download: { status: "completed", sourceId: "source-1", updatedAt: 1000 },
      });
    }
    if (url.endsWith("/api/jobs")) {
      jobChecks += 1;
      return Response.json({
        jobs: [{
          id: "job-1",
          sourceId: "source-1",
          status: "completed",
          createdAt: 1001,
          render: { status: jobChecks === 1 ? "uploading" : "completed" },
        }],
      });
    }
    return Response.json({}, { status: 404 });
  };
  const job = await finishAutomaticJob("download-1", fetchImpl, async () => undefined, 2);
  assert.equal(job.id, "job-1");
  assert.equal(requests.length, 4);
  assert.equal(requests[1].init.method, undefined);
  assert.equal(requests[3].init.method, undefined);
});
