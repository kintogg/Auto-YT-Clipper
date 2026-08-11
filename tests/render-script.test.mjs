import assert from "node:assert/strict";
import { access, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildCodexCaptionDetectionArgs,
  captionWordsForMoment,
  createAss,
  createSrt,
  deleteRenderedOutput,
  detectBurnedCaptions,
  ffmpegArgs,
  parseArgs,
  parseTimedCaptions,
  automaticCaptionPolicy,
  wrapCaptionWords,
} from "../scripts/render-clips.mjs";

test("an explicit no-upload flag overrides the automatic-upload environment", () => {
  const previous = process.env.CLIPPILOT_AUTO_UPLOAD;
  process.env.CLIPPILOT_AUTO_UPLOAD = "true";
  try {
    assert.equal(parseArgs(["--no-upload"]).autoUpload, false);
  } finally {
    if (previous === undefined) delete process.env.CLIPPILOT_AUTO_UPLOAD;
    else process.env.CLIPPILOT_AUTO_UPLOAD = previous;
  }
});

test("captions are burned by default unless detection is explicitly requested", () => {
  assert.equal(parseArgs([]).captionMode, "always");
  assert.equal(parseArgs(["--captions", "auto"]).captionMode, "auto");
  assert.equal(parseArgs(["--no-burn"]).captionMode, "never");
});

test("burns captions when the optional visual caption detector is unavailable", async () => {
  const previous = {
    gemini: process.env.GEMINI_API_KEY,
    detector: process.env.CAPTION_DETECTOR,
    codexUrl: process.env.CODEX_CLI_SERVICE_URL,
  };
  delete process.env.GEMINI_API_KEY;
  delete process.env.CAPTION_DETECTOR;
  delete process.env.CODEX_CLI_SERVICE_URL;
  try {
    assert.equal(
      await detectBurnedCaptions({
        input: "missing-source.mp4",
        moment: { startSeconds: 0, endSeconds: 10 },
      }),
      false,
    );
  } finally {
    for (const [key, value] of [
      ["GEMINI_API_KEY", previous.gemini],
      ["CAPTION_DETECTOR", previous.detector],
      ["CODEX_CLI_SERVICE_URL", previous.codexUrl],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("Codex caption detector uses image inputs and structured read-only output", () => {
  const args = buildCodexCaptionDetectionArgs({
    framePaths: ["frame-01.jpg", "frame-02.jpg"],
    schemaPath: "schema.json",
    outputPath: "result.json",
    model: "gpt-5.6-luna",
    reasoningEffort: "low",
  });
  assert.ok(args.includes("--ephemeral"));
  assert.ok(args.includes("read-only"));
  assert.equal(args.filter((value) => value === "--image").length, 2);
  assert.ok(args.includes("--output-schema"));
  assert.ok(args.includes("--output-last-message"));
  assert.ok(args.includes('model_reasoning_effort="low"'));
  assert.ok(args.findIndex((value) => value.startsWith("Inspect only")) < args.indexOf("--image"));
});

test("post-upload cleanup deletes only a rendered file inside its output directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "clippilot-delete-"));
  const rendered = join(directory, "clip-01.mp4");
  await writeFile(rendered, "rendered clip");
  await deleteRenderedOutput(directory, rendered);
  await assert.rejects(access(rendered));
  await assert.rejects(
    deleteRenderedOutput(directory, join(directory, "..", "source.mp4")),
    /outside the output directory/,
  );
});

test("creates relative SRT captions from a clip moment", () => {
  const srt = createSrt({
    startSeconds: 42,
    endSeconds: 48,
    captionLines: ["THE SMALL SHIFT", "CHANGED EVERYTHING"],
  });

  assert.match(srt, /00:00:00,000 --> 00:00:03,000/);
  assert.match(srt, /00:00:03,000 --> 00:00:06,000/);
  assert.match(srt, /THE SMALL SHIFT/);
});

test("builds a vertical H.264 render command without shell execution", () => {
  const args = ffmpegArgs({
    input: "source.mp4",
    output: "clip.mp4",
    subtitle: "clip.srt",
    moment: { startSeconds: 10, endSeconds: 40 },
    burnCaptions: false,
  });

  const filters = args[args.indexOf("-vf") + 1];
  assert.ok(args.includes("-nostdin"));
  assert.match(filters, /force_original_aspect_ratio=decrease/);
  assert.match(filters, /scale=270:480/);
  assert.match(filters, /gblur=sigma=12/);
  assert.match(filters, /overlay=/);
  assert.doesNotMatch(filters, /subtitles=/);
  assert.ok(args.includes("libx264"));
  assert.ok(args.includes("30"));
  assert.equal(args.at(-1), "clip.mp4");
});

test("preserves portrait sources without the landscape crop and blur stack", () => {
  const args = ffmpegArgs({
    input: "vertical-source.mp4",
    output: "clip.mp4",
    subtitle: "clip.ass",
    moment: { startSeconds: 0, endSeconds: 20 },
    burnCaptions: false,
    sourceDimensions: { width: 360, height: 640 },
  });

  const filters = args[args.indexOf("-vf") + 1];
  assert.match(filters, /scale=1080:1920:force_original_aspect_ratio=decrease/);
  assert.match(filters, /pad=1080:1920/);
  assert.doesNotMatch(filters, /split=2|crop=|gblur|overlay=/);
});

test("portrait sources are inspected while landscape sources always receive captions", () => {
  assert.equal(automaticCaptionPolicy({ width: 360, height: 640 }), "inspect-portrait");
  assert.equal(automaticCaptionPolicy({ width: 1280, height: 720 }), "always-caption-landscape");
  assert.equal(automaticCaptionPolicy(null), "inspect-unknown");
});

test("long caption phrases wrap inside the vertical safe area", () => {
  const lines = wrapCaptionWords([
    { text: "MINECRAFT" },
    { text: "ACHIEVEMENTS" },
  ]);
  assert.deepEqual(lines.map((line) => line.map((word) => word.text)), [
    ["MINECRAFT"],
    ["ACHIEVEMENTS"],
  ]);
  const ass = createAss(
    { startSeconds: 0, endSeconds: 2 },
    [
      { text: "Minecraft", start: 0, end: 1 },
      { text: "achievements", start: 1, end: 2 },
    ],
  );
  assert.match(ass, /MINECRAFT/);
  assert.match(ass, /ACHIEVEMENTS/);
  assert.match(ass, /\\N/);
});

test("creates modern word-highlight ASS captions", () => {
  const ass = createAss({
    startSeconds: 10,
    endSeconds: 14,
    captionLines: ["Keep the whole frame"],
  });
  assert.match(ass, /PlayResX: 1080/);
  assert.match(ass, /DejaVu Sans,76/);
  assert.match(ass, /\\pos\(540,1160\)/);
  assert.match(ass, /\\c&H00E631FF&/);
  assert.match(ass, /KEEP/);
  assert.equal((ass.match(/^Dialogue:/gm) ?? []).length, 4);
});

test("uses YouTube VTT word timestamps instead of evenly spreading captions", () => {
  const words = parseTimedCaptions(`WEBVTT

00:00:10.000 --> 00:00:12.000
Old rolling caption
This<00:00:10.250><c> moves</c><00:00:10.800><c> fast</c>

00:00:12.000 --> 00:00:12.010
This moves fast
`);
  const relative = captionWordsForMoment(words, {
    startSeconds: 10,
    endSeconds: 12,
  });
  assert.deepEqual(relative.map((word) => word.text), ["This", "moves", "fast"]);
  assert.equal(relative[0].end, 0.25);
  assert.equal(relative[1].start, 0.25);
  const ass = createAss({ startSeconds: 10, endSeconds: 12 }, relative);
  assert.match(ass, /0:00:00\.00,0:00:00\.25/);
  assert.match(ass, /THIS/);
  assert.match(ass, /MOVES/);
  assert.match(ass, /FAST/);
});
