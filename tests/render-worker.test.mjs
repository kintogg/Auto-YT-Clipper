import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRendererArgs,
  createRenderServer,
} from "../services/render-worker/server.mjs";

test("automatic worker renders one strongest moment and forces public upload cleanup", () => {
  const args = buildRendererArgs({
    sourcePath: "C:/work/source.mp4",
    planPath: "C:/work/plan.json",
    captionsPath: "C:/work/source.vtt",
    outputDirectory: "C:/work/output",
    visibility: "public",
    momentLimit: 1,
  });
  assert.deepEqual(args.slice(-6), [
    "--upload-youtube",
    "--delete-after-upload",
    "--youtube-visibility",
    "public",
    "--moment",
    "0",
  ]);
  assert.ok(args.includes("--source-captions"));
  assert.deepEqual(args.slice(args.indexOf("--captions"), args.indexOf("--captions") + 2), [
    "--captions",
    "always",
  ]);
});

test("render worker allows explicit automatic caption detection", () => {
  const args = buildRendererArgs({
    sourcePath: "source.mp4",
    planPath: "plan.json",
    captionsPath: null,
    outputDirectory: "output",
    visibility: "private",
    momentLimit: 1,
    captionMode: "auto",
  });
  assert.deepEqual(args.slice(args.indexOf("--captions"), args.indexOf("--captions") + 2), [
    "--captions",
    "auto",
  ]);
});

test("render worker rejects unauthenticated jobs before doing work", async (context) => {
  const server = createRenderServer({
    appRoot: process.cwd(),
    renderScript: "missing-render-script",
    ffmpegPath: "missing-ffmpeg",
    serviceToken: "a".repeat(32),
    maxConcurrent: 1,
    momentLimit: 1,
    visibility: "public",
    workRoot: process.cwd(),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 401);
});
