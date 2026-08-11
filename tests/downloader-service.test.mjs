import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUploadRanges,
  buildYtDlpArgs,
  buildYtDlpFormatSelector,
  buildYtDlpMetadataArgs,
  normalizeYouTubeVideoUrl,
  normalizeDownloadWindow,
  parseProgressLine,
  estimateSectionProgress,
} from "../services/downloader/server.mjs";
import { selectRandomThirtyMinuteWindow } from "../lib/media-window.mjs";

test("accepts one YouTube video and normalizes supported URL shapes", () => {
  assert.equal(
    normalizeYouTubeVideoUrl("https://youtu.be/abc123XYZ_-"),
    "https://www.youtube.com/watch?v=abc123XYZ_-",
  );
  assert.equal(
    normalizeYouTubeVideoUrl("https://www.youtube.com/shorts/abc123XYZ_-"),
    "https://www.youtube.com/watch?v=abc123XYZ_-",
  );
});

test("bounds a one-shot livestream window and starts from the live beginning", () => {
  const downloadWindow = normalizeDownloadWindow({
    startSeconds: 3600,
    endSeconds: 5400,
    liveFromStart: true,
  });
  const args = buildYtDlpArgs({
    sourceUrl: "https://youtube.com/watch?v=abc123XYZ_-",
    outputDirectory: "C:\\clip-jobs\\live",
    maxBytes: 250_000_000,
    downloadWindow,
  });
  const sectionFlag = args.indexOf("--download-sections");
  assert.equal(args[sectionFlag + 1], "*3600-5400");
  assert.ok(args.includes("--live-from-start"));
  assert.ok(args.includes("--force-keyframes-at-cuts"));
  assert.ok(args.includes("bv[height<=720]+ba/b[height<=720][vcodec!=none]"));
  assert.throws(
    () => normalizeDownloadWindow({ startSeconds: 0, endSeconds: 1801 }),
    /30 minutes or less/,
  );
});

test("long videos select one stable random 30-minute interior window", () => {
  const first = selectRandomThirtyMinuteWindow("video-123", 6 * 60 * 60);
  const second = selectRandomThirtyMinuteWindow("video-123", 6 * 60 * 60);
  assert.deepEqual(first, second);
  assert.equal(first.endSeconds - first.startSeconds, 1800);
  assert.ok(first.startSeconds >= 300);
  assert.ok(first.endSeconds <= 6 * 60 * 60 - 300);
  assert.equal(selectRandomThirtyMinuteWindow("short", 1800), null);

  const metadataArgs = buildYtDlpMetadataArgs({
    sourceUrl: "https://youtube.com/watch?v=abc123XYZ_-",
    cookiesFile: "/secure/youtube.cookies.txt",
    jsRuntime: "node:/usr/bin/node",
  });
  assert.ok(metadataArgs.includes("--skip-download"));
  assert.ok(metadataArgs.includes("--dump-single-json"));
  assert.ok(metadataArgs.includes("/secure/youtube.cookies.txt"));
});

test("rejects playlists, channels, and non-YouTube sources", () => {
  assert.throws(
    () =>
      normalizeYouTubeVideoUrl(
        "https://www.youtube.com/watch?v=abc123XYZ_-&list=PL123",
      ),
    /Playlists are not supported/,
  );
  assert.throws(
    () => normalizeYouTubeVideoUrl("https://www.youtube.com/@channel"),
    /one YouTube video/,
  );
  assert.throws(
    () => normalizeYouTubeVideoUrl("https://example.com/video"),
    /Only YouTube video URLs/,
  );
});

test("builds a no-playlist binary invocation without cookies by default", () => {
  const args = buildYtDlpArgs({
    sourceUrl: "https://youtube.com/watch?v=abc123XYZ_-",
    outputDirectory: "C:\\clip-jobs\\one",
    maxBytes: 250_000_000,
  });
  assert.ok(args.includes("--no-playlist"));
  assert.ok(args.includes("--max-filesize"));
  assert.ok(args.includes("--write-auto-subs"));
  assert.ok(args.includes("--merge-output-format"));
  const selector = args[args.indexOf("--format") + 1];
  assert.equal(selector, buildYtDlpFormatSelector({ maxBytes: 250_000_000 }));
  assert.match(selector, /bv\[height<=1080\]\[filesize_approx<230000000\]\+ba/);
  assert.match(selector, /bv\[height<=1080\]\[filesize<230000000\]\+ba/);
  assert.match(selector, /b\[height<=1080\]\[filesize_approx<250000000\]/);
  assert.match(selector, /bv\[height<=1080\]\+ba\/b\[height<=1080\]/);
  assert.ok(args.includes("--sleep-subtitles"));
  assert.ok(args.includes("--retry-sleep"));
  assert.equal(args.at(-1), "https://www.youtube.com/watch?v=abc123XYZ_-");
  assert.equal(args.some((value) => /cookie|browser|username|password/i.test(value)), false);
});

test("enables a configured JavaScript runtime for YouTube extraction", () => {
  const args = buildYtDlpArgs({
    sourceUrl: "https://youtube.com/watch?v=abc123XYZ_-",
    outputDirectory: "C:\\clip-jobs\\one",
    maxBytes: 250_000_000,
    jsRuntime: "node:/usr/bin/node",
  });
  const runtimeFlag = args.indexOf("--js-runtimes");
  assert.notEqual(runtimeFlag, -1);
  assert.equal(args[runtimeFlag + 1], "node:/usr/bin/node");
});

test("adds an explicitly configured server-side cookies file", () => {
  const cookiesFile = "C:\\clip-secrets\\youtube.cookies.txt";
  const args = buildYtDlpArgs({
    sourceUrl: "https://youtube.com/watch?v=abc123XYZ_-",
    outputDirectory: "C:\\clip-jobs\\one",
    maxBytes: 250_000_000,
    cookiesFile,
  });
  const cookiesFlag = args.indexOf("--cookies");
  assert.notEqual(cookiesFlag, -1);
  assert.equal(args[cookiesFlag + 1], cookiesFile);
  assert.equal(args.includes("--cookies-from-browser"), false);
});

test("reuses the local Chromium uploader profile when enabled", () => {
  const browserProfile = "C:\\clip-secrets\\youtube-profile";
  const args = buildYtDlpArgs({
    sourceUrl: "https://youtube.com/watch?v=abc123XYZ_-",
    outputDirectory: "C:\\clip-jobs\\one",
    maxBytes: 250_000_000,
    browserProfile,
  });
  const browserFlag = args.indexOf("--cookies-from-browser");
  assert.notEqual(browserFlag, -1);
  assert.equal(args[browserFlag + 1], `chromium:${browserProfile}`);
  assert.equal(args.includes("--cookies"), false);
});

test("the signed-in browser profile takes precedence over an exported cookie file", () => {
  const args = buildYtDlpArgs({
    sourceUrl: "https://youtube.com/watch?v=abc123XYZ_-",
    outputDirectory: "C:\\clip-jobs\\one",
    maxBytes: 250_000_000,
    cookiesFile: "C:\\clip-secrets\\youtube.cookies.txt",
    browserProfile: "C:\\clip-secrets\\youtube-profile",
  });
  assert.ok(args.includes("--cookies-from-browser"));
  assert.equal(args.includes("--cookies"), false);
});

test("parses machine-readable download progress", () => {
  assert.equal(parseProgressLine("YTDLP_PROGRESS: 42.7%"), 43);
  assert.equal(parseProgressLine("[download] waiting"), null);
});

test("splits large artifacts into bounded multipart ranges", () => {
  const chunkBytes = 5 * 1024 * 1024;
  const ranges = buildUploadRanges(chunkBytes * 2 + 17, chunkBytes);
  assert.deepEqual(ranges, [
    { partNumber: 1, start: 0, length: chunkBytes },
    { partNumber: 2, start: chunkBytes, length: chunkBytes },
    { partNumber: 3, start: chunkBytes * 2, length: 17 },
  ]);
});

test("estimates visible range-download progress from growing artifact bytes", () => {
  assert.equal(estimateSectionProgress(0, 250_000_000), 1);
  assert.equal(estimateSectionProgress(125_000_000, 250_000_000), 45);
  assert.equal(estimateSectionProgress(500_000_000, 250_000_000), 90);
});
