#!/usr/bin/env node

import { resolve } from "node:path";
import { detectBurnedCaptions } from "./render-clips.mjs";

const input = process.argv[2];
const startSeconds = Number(process.argv[3] ?? 0);
const endSeconds = Number(process.argv[4] ?? startSeconds + 30);
if (!input || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) {
  throw new Error("Usage: node scripts/check-caption-detection.mjs INPUT START_SECONDS END_SECONDS");
}

const detected = await detectBurnedCaptions({
  input: resolve(input),
  moment: { startSeconds, endSeconds },
});
process.stdout.write(`${JSON.stringify({ detected })}\n`);
