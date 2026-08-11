import assert from "node:assert/strict";
import { access, readFile, stat } from "node:fs/promises";
import test from "node:test";

const pageUrl = new URL("../app/page.tsx", import.meta.url);
const layoutUrl = new URL("../app/layout.tsx", import.meta.url);
const ogUrl = new URL("../public/og.png", import.meta.url);

test("ships the focused private ClipPilot workflow and provider controls", async () => {
  const page = await readFile(pageUrl, "utf8");

  assert.match(page, /Owner access/);
  assert.match(page, /Welcome back/);
  assert.match(page, /Build clips/);
  assert.match(page, /Clip moments/);
  assert.match(page, /Download full clip plan/);
  assert.match(page, /OpenRouter/);
  assert.match(page, /Gemini/);
  assert.match(page, /Codex CLI/);
  assert.match(page, /ChatGPT subscription/);
  assert.match(page, /\/api\/settings\/provider/);
  assert.match(page, /\/api\/jobs/);
  assert.match(page, /Source video/);
  assert.match(page, /\/api\/downloads/);
  assert.match(page, /\/api\/auth\/login/);
  assert.doesNotMatch(page, /Trend AutoPilot/);
  assert.doesNotMatch(page, /Render & upload/);
});

test("ships site-specific metadata and social card", async () => {
  const layout = await readFile(layoutUrl, "utf8");
  await access(ogUrl);
  const image = await stat(ogUrl);

  assert.match(layout, /private AI clip studio/);
  assert.match(layout, /\/og\.png/);
  assert.ok(image.size > 100_000);
});
