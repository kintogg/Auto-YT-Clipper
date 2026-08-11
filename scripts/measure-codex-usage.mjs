#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const transcriptPath = option("--transcript");
const title = option("--title") ?? "ClipPilot source";
if (!transcriptPath) {
  process.stderr.write(
    "Usage: npm run codex:measure -- --transcript source.en.vtt --title \"Video title\"\n",
  );
  process.exitCode = 2;
} else {
  const serviceUrl = process.env.CODEX_CLI_SERVICE_URL?.trim();
  const token = process.env.CODEX_CLI_SERVICE_TOKEN?.trim();
  if (!serviceUrl || !token) {
    throw new Error("CODEX_CLI_SERVICE_URL and CODEX_CLI_SERVICE_TOKEN are required.");
  }
  const transcript = (await readFile(resolve(transcriptPath), "utf8")).slice(
    0,
    120_000,
  );
  const response = await fetch(new URL("/analyze", serviceUrl), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ title, transcript }),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error ?? "Codex usage measurement failed.");
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        model: payload.model,
        usage: payload.usage,
        moments: payload.analysis?.moments?.length ?? 0,
      },
      null,
      2,
    )}\n`,
  );
}
