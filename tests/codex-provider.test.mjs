import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAnalysisPrompt,
  buildCodexArgs,
  parseDeviceLoginOutput,
  parseCodexAnalysis,
  parseCodexUsage,
  repairMinuteDecimalMoment,
} from "../services/codex-provider/server.mjs";
import {
  normalizeTranscriptForAi,
  sliceCaptionWindow,
  splitTranscriptWindows,
} from "../lib/transcript.mjs";

test("extracts the current unequal-group Codex device code from terminal output", () => {
  const parsed = parseDeviceLoginOutput(
    [
      "\u001b[94mhttps://auth.openai.com/codex/device\u001b[m",
      "Enter this one-time code (expires in 15 minutes)",
      "\u001b[94m7E5Y-949QJ\u001b[m",
    ].join("\n"),
  );
  assert.deepEqual(parsed, {
    verificationUrl: "https://auth.openai.com/codex/device",
    userCode: "7E5Y-949QJ",
  });
});

test("does not mistake ordinary hyphenated terminal text for a device code", () => {
  assert.equal(
    parseDeviceLoginOutput("Starting official Codex device sign-in").userCode,
    null,
  );
});

test("live captions are trimmed to 1:00–1:30 and shifted to local time", () => {
  const sliced = sliceCaptionWindow(`WEBVTT

00:59:59.000 --> 01:00:02.000
Before <01:00:01.000>inside

01:29:58.000 --> 01:30:02.000
Ending

01:31:00.000 --> 01:31:02.000
Too late
`, 3600, 5400);
  assert.match(sliced, /00:00:00\.000 --> 00:00:02\.000/);
  assert.match(sliced, /<00:00:01\.000>inside/);
  assert.match(sliced, /00:29:58\.000 --> 00:30:00\.000/);
  assert.doesNotMatch(sliced, /Too late/);
});

test("long transcripts are divided into 30-minute timestamp windows", () => {
  const windows = splitTranscriptWindows(
    [
      "[00:00:01] opening",
      "[00:29:59] first section",
      "[00:30:00] second section",
      "[01:00:01] third section",
    ].join("\n"),
  );
  assert.deepEqual(windows, [
    "[00:00:01] opening\n[00:29:59] first section",
    "[00:30:00] second section",
    "[01:00:01] third section",
  ]);
});

test("Codex CLI uses an ephemeral read-only structured-output run", () => {
  const args = buildCodexArgs({
    schemaPath: "schema.json",
    outputPath: "result.json",
    model: "gpt-5.6-luna",
    reasoningEffort: "low",
  });
  assert.deepEqual(args.slice(0, 6), [
    "exec",
    "--ephemeral",
    "--sandbox",
    "read-only",
    "--ignore-user-config",
    "--skip-git-repo-check",
  ]);
  assert.ok(args.includes("--output-schema"));
  assert.ok(args.includes("--output-last-message"));
  assert.ok(args.includes("--json"));
  assert.ok(args.includes("gpt-5.6-luna"));
  assert.ok(args.includes('model_reasoning_effort="low"'));
  assert.equal(args.at(-1), "-");
  assert.ok(!args.includes("--yolo"));
  assert.ok(!args.includes("workspace-write"));
});

test("Codex JSONL usage is normalized for per-video reporting", () => {
  const usage = parseCodexUsage([
    JSON.stringify({ type: "turn.started" }),
    JSON.stringify({
      type: "turn.completed",
      usage: {
        input_tokens: 24763,
        cached_input_tokens: 24448,
        output_tokens: 122,
        reasoning_output_tokens: 8,
      },
    }),
  ].join("\n"));
  assert.deepEqual(usage, {
    inputTokens: 24763,
    cachedInputTokens: 24448,
    outputTokens: 122,
    reasoningOutputTokens: 8,
    totalTokens: 24885,
  });
});

test("Codex prompt protects complete clip endings", () => {
  const prompt = buildAnalysisPrompt({
    title: "Test source",
    transcript: "00:00 This is a transcript with a complete payoff.",
  });
  assert.match(prompt, /include its payoff/i);
  assert.match(prompt, /Never end mid-sentence or mid-action/i);
  assert.match(prompt, /Do not browse, run commands, or read files/i);
  assert.match(prompt, /\[00:01:05\] is 65/i);
});

test("repairs minute.second timestamps that would create a sub-second clip", () => {
  const repaired = repairMinuteDecimalMoment(
    { startSeconds: 0.37, endSeconds: 0.52 },
    "[00:00:00] intro\n[00:00:37] setup\n[00:00:52] payoff",
  );
  assert.equal(repaired.startSeconds, 37);
  assert.equal(repaired.endSeconds, 52);
});

test("keeps valid elapsed-second timestamps unchanged", () => {
  const moment = { startSeconds: 10.5, endSeconds: 42.25 };
  assert.deepEqual(
    repairMinuteDecimalMoment(moment, "[00:00:10] setup\n[00:00:42] payoff"),
    moment,
  );
});

test("rolling YouTube VTT becomes compact timestamped speech", () => {
  const transcript = normalizeTranscriptForAi(`WEBVTT

00:00:10.000 --> 00:00:12.000
Old rolling caption
This<00:00:10.250><c> moves</c><00:00:10.800><c> fast</c>

00:00:12.000 --> 00:00:12.010
This moves fast
`);
  assert.match(transcript, /^\[00:00:10\] This moves fast$/);
  assert.equal((transcript.match(/This/g) ?? []).length, 1);
});

test("Codex analysis parser keeps valid timed moments", () => {
  const analysis = parseCodexAnalysis({
    summary: "One strong moment.",
    moments: [
      {
        startSeconds: 10,
        endSeconds: 42,
        title: "The payoff",
        hook: "Wait for it",
        captionLines: ["Wait for it", "There it is"],
        socialCaption: "The moment everything clicks.",
        hashtags: ["#Shorts", "#Creator"],
        rationale: "Self-contained",
        confidence: 0.9,
      },
      { startSeconds: 9, endSeconds: 8 },
    ],
  });
  assert.equal(analysis.moments.length, 1);
  assert.equal(analysis.moments[0].title, "The payoff");
});
