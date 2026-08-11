import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTrendingApiUrl,
  buildTrendYtDlpArgs,
  candidateEligibility,
  discoverTrending,
  normalizeTrendSettings,
  parseCaptionTranscript,
} from "../services/trend-autopilot/server.mjs";

test("normalizes bounded personal Trend AutoPilot settings", () => {
  const settings = normalizeTrendSettings({
    enabled: true,
    autoUpload: true,
    region: "in",
    categoryId: "20",
    intervalMinutes: 2,
    maxPerRun: 99,
    visibility: "private",
    allowedChannelIds: [
      "UCabcdefghijklmnopqrstuv",
      "not-a-channel",
    ],
  });
  assert.equal(settings.enabled, true);
  assert.equal(settings.autoUpload, true);
  assert.equal(settings.region, "IN");
  assert.equal(settings.categoryId, "20");
  assert.equal(settings.intervalMinutes, 15);
  assert.equal(settings.maxPerRun, 5);
  assert.deepEqual(settings.allowedChannelIds, [
    "UCabcdefghijklmnopqrstuv",
  ]);
});

test("builds the official most-popular chart request", () => {
  const url = buildTrendingApiUrl(
    normalizeTrendSettings({ region: "GB", categoryId: "28" }),
  );
  assert.equal(url.searchParams.get("chart"), "mostPopular");
  assert.equal(url.searchParams.get("regionCode"), "GB");
  assert.equal(url.searchParams.get("videoCategoryId"), "28");
  assert.equal(
    url.searchParams.get("part"),
    "snippet,statistics,status,contentDetails",
  );
});

test("allows Creative Commons or explicitly allowlisted channels", () => {
  const settings = normalizeTrendSettings({
    allowedChannelIds: ["UCabcdefghijklmnopqrstuv"],
  });
  assert.deepEqual(
    candidateEligibility(
      { status: { license: "creativeCommon" }, snippet: { channelId: "other" } },
      settings,
    ),
    { eligible: true, basis: "creative_commons" },
  );
  assert.deepEqual(
    candidateEligibility(
      {
        status: { license: "youtube" },
        snippet: { channelId: "UCabcdefghijklmnopqrstuv" },
      },
      settings,
    ),
    { eligible: true, basis: "allowed_channel" },
  );
  assert.equal(
    candidateEligibility(
      { status: { license: "youtube" }, snippet: { channelId: "other" } },
      settings,
    ).eligible,
    false,
  );
});

test("discovers chart metadata without exposing the API key", async () => {
  let requested;
  const videos = await discoverTrending(
    async (url) => {
      requested = url;
      return new Response(
        JSON.stringify({
          items: [
            {
              id: "abc123XYZ_-",
              snippet: {
                title: "Popular test",
                channelId: "UCabcdefghijklmnopqrstuv",
                channelTitle: "Test channel",
              },
              status: { license: "creativeCommon" },
              statistics: { viewCount: "1200" },
              contentDetails: { duration: "PT4M" },
            },
          ],
        }),
      );
    },
    "server-secret",
    normalizeTrendSettings({}),
  );
  assert.equal(requested.searchParams.get("key"), "server-secret");
  assert.equal(videos[0].eligible, true);
  assert.equal(videos[0].viewCount, 1200);
  assert.doesNotMatch(JSON.stringify(videos), /server-secret/);
});

test("turns VTT cues into timestamped AI transcript text", () => {
  const transcript = parseCaptionTranscript(
    "WEBVTT\n\n00:00:04.000 --> 00:00:07.000\nBuild the smallest useful system.\n",
  );
  assert.match(
    transcript,
    /\[00:00:04\] Build the smallest useful system/,
  );
});

test("yt-dlp trend jobs remain one-video, captioned jobs", () => {
  const args = buildTrendYtDlpArgs(
    { url: "https://www.youtube.com/watch?v=abc123XYZ_-" },
    "C:\\work\\one",
  );
  assert.ok(args.includes("--no-playlist"));
  assert.ok(args.includes("--write-auto-subs"));
  assert.equal(args.at(-1), "https://www.youtube.com/watch?v=abc123XYZ_-");
});

