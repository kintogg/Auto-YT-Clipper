#!/usr/bin/env node

import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright";

const profile = resolve(process.argv[2] ?? ".clippilot-youtube-profile");
const output = resolve(process.argv[3] ?? "secrets/youtube-session.json");
await mkdir(dirname(output), { recursive: true });
const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  channel: process.env.YOUTUBE_BROWSER_CHANNEL ?? "chrome",
});
try {
  const cookies = await context.cookies([
    "https://youtube.com",
    "https://studio.youtube.com",
    "https://accounts.google.com",
  ]);
  await writeFile(output, JSON.stringify(cookies), "utf8");
  await chmod(output, 0o600).catch(() => undefined);
  process.stdout.write(`Exported ${cookies.length} browser cookies to ${output}\n`);
} finally {
  await context.close();
}
