#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeTranscriptForAi } from "../../lib/transcript.mjs";

const serviceDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(serviceDirectory, "..", "..");

export const analysisSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    moments: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          startSeconds: { type: "number", minimum: 0 },
          endSeconds: { type: "number", minimum: 0 },
          title: { type: "string" },
          hook: { type: "string" },
          captionLines: {
            type: "array",
            minItems: 2,
            maxItems: 4,
            items: { type: "string" },
          },
          socialCaption: { type: "string" },
          hashtags: {
            type: "array",
            minItems: 3,
            maxItems: 6,
            items: { type: "string" },
          },
          rationale: { type: "string" },
          confidence: { type: "number", minimum: 0, maximum: 1 },
        },
        required: [
          "startSeconds",
          "endSeconds",
          "title",
          "hook",
          "captionLines",
          "socialCaption",
          "hashtags",
          "rationale",
          "confidence",
        ],
      },
    },
  },
  required: ["summary", "moments"],
};

function integerEnv(name, fallback) {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function resolveCodexInvocation() {
  const configured = process.env.CODEX_PATH?.trim();
  const launcher =
    configured || resolve(projectRoot, "node_modules", "@openai", "codex", "bin", "codex.js");
  if (extname(launcher).toLowerCase() === ".js") {
    return { command: process.execPath, prefixArgs: [launcher] };
  }
  return { command: launcher, prefixArgs: [] };
}

export function buildCodexArgs({
  schemaPath,
  outputPath,
  model,
  reasoningEffort,
}) {
  const args = [
    "exec",
    "--ephemeral",
    "--sandbox",
    "read-only",
    "--ignore-user-config",
    "--skip-git-repo-check",
    "--json",
    "--output-schema",
    schemaPath,
    "--output-last-message",
    outputPath,
  ];
  if (model?.trim()) args.push("--model", model.trim());
  if (reasoningEffort?.trim()) {
    args.push("--config", `model_reasoning_effort=${JSON.stringify(reasoningEffort.trim())}`);
  }
  args.push("-");
  return args;
}

export function parseCodexUsage(stdout) {
  let latest = null;
  for (const line of String(stdout).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event?.type !== "turn.completed" || !event.usage) continue;
      const inputTokens = Math.max(0, Number(event.usage.input_tokens) || 0);
      const cachedInputTokens = Math.max(
        0,
        Number(event.usage.cached_input_tokens) || 0,
      );
      const outputTokens = Math.max(0, Number(event.usage.output_tokens) || 0);
      const reasoningOutputTokens = Math.max(
        0,
        Number(event.usage.reasoning_output_tokens) || 0,
      );
      latest = {
        inputTokens,
        cachedInputTokens,
        outputTokens,
        reasoningOutputTokens,
        totalTokens: inputTokens + outputTokens,
      };
    } catch {
      // Ignore non-JSON diagnostics and continue looking for turn.completed.
    }
  }
  return latest;
}

export function buildAnalysisPrompt({ title, transcript }) {
  return [
    "You are ClipPilot's editorial analyst for a private clip-building workflow.",
    "Analyze only the supplied transcript/captions. Do not browse, run commands, or read files.",
    "Return only JSON matching the supplied schema.",
    "Find 3-8 compelling, self-contained vertical-video moments, usually 20-60 seconds.",
    "startSeconds and endSeconds must be elapsed seconds as ordinary numbers. For example, [00:00:37] is 37, [00:01:05] is 65, and [01:02:03] is 3723. Never encode timestamps as minute.second decimals.",
    "Each clip must include its payoff and enough resolution after the climax to feel complete.",
    "Prefer an ending at a sentence, reaction, silence, or scene boundary. Never end mid-sentence or mid-action.",
    "Never invent quotes or timestamps. Keep caption lines short and faithful.",
    "Write a natural post caption under 300 characters and 3-6 relevant hashtags including #Shorts.",
    `Source title: ${title}`,
    "",
    "Transcript/captions:",
    transcript,
  ].join("\n");
}

function runCommand(args, options = {}) {
  const { command, prefixArgs } = resolveCodexInvocation();
  const timeoutMs = options.timeoutMs ?? integerEnv("CODEX_CLI_TIMEOUT_MS", 180_000);
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, [...prefixArgs, ...args], {
      cwd: options.cwd ?? projectRoot,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      child.kill();
      if (!settled) {
        settled = true;
        rejectPromise(new Error(`Codex CLI timed out after ${timeoutMs}ms.`));
      }
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      if (!settled) {
        settled = true;
        rejectPromise(error);
      }
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (settled) return;
      settled = true;
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(options.input ?? "");
  });
}

function transcriptEndSeconds(transcript) {
  let latest = 0;
  for (const match of String(transcript).matchAll(/\[(\d{2}):(\d{2}):(\d{2})\]/g)) {
    latest = Math.max(
      latest,
      Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]),
    );
  }
  return latest;
}

function minuteDecimalToSeconds(value) {
  const wholeMinutes = Math.floor(value);
  const secondsPart = Math.round((value - wholeMinutes) * 100);
  if (secondsPart < 0 || secondsPart >= 60) return null;
  return wholeMinutes * 60 + secondsPart;
}

export function repairMinuteDecimalMoment(moment, transcript) {
  const duration = moment.endSeconds - moment.startSeconds;
  if (duration >= 3) return moment;
  const startSeconds = minuteDecimalToSeconds(moment.startSeconds);
  const endSeconds = minuteDecimalToSeconds(moment.endSeconds);
  const transcriptEnd = transcriptEndSeconds(transcript);
  const repairedDuration = endSeconds - startSeconds;
  if (
    startSeconds === null ||
    endSeconds === null ||
    repairedDuration < 3 ||
    repairedDuration > 90 ||
    (transcriptEnd > 0 && endSeconds > transcriptEnd + 10)
  ) {
    return moment;
  }
  return { ...moment, startSeconds, endSeconds };
}

export function parseCodexAnalysis(value, transcript = "") {
  const parsed =
    typeof value === "string"
      ? JSON.parse(value.replace(/^```json\s*|\s*```$/g, ""))
      : value;
  if (!parsed || typeof parsed.summary !== "string" || !Array.isArray(parsed.moments)) {
    throw new Error("Codex CLI returned an unexpected result shape.");
  }
  parsed.moments = parsed.moments
    .map((moment) => repairMinuteDecimalMoment(moment, transcript))
    .filter(
      (moment) =>
        Number.isFinite(moment?.startSeconds) &&
        Number.isFinite(moment?.endSeconds) &&
        moment.endSeconds - moment.startSeconds >= 3,
    )
    .slice(0, 8);
  if (!parsed.moments.length) {
    throw new Error("Codex CLI did not return any valid clip moments.");
  }
  return parsed;
}

export async function getCodexStatus() {
  try {
    const version = await runCommand(["--version"], { timeoutMs: 10_000 });
    if (version.code !== 0) {
      return {
        installed: false,
        authenticated: false,
        error: (version.stderr || version.stdout).trim().slice(0, 500),
      };
    }
    const login = await runCommand(["login", "status"], { timeoutMs: 10_000 });
    return {
      installed: true,
      authenticated: login.code === 0,
      version: version.stdout.trim(),
      authStatus: (login.stdout || login.stderr).trim().slice(0, 200),
    };
  } catch (error) {
    return {
      installed: false,
      authenticated: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function runCodexAnalysis(input) {
  const title = String(input?.title ?? "Untitled source").trim().slice(0, 300);
  const transcript = normalizeTranscriptForAi(input?.transcript ?? "");
  const model = String(input?.model ?? "").trim().slice(0, 100);
  const reasoningEffort = String(input?.reasoningEffort ?? "").trim().toLowerCase();
  if (reasoningEffort && !new Set(["low", "medium", "high", "xhigh"]).has(reasoningEffort)) {
    const error = new Error("Codex reasoning effort must be low, medium, high, or xhigh.");
    error.status = 400;
    throw error;
  }
  if (transcript.length < 80) {
    const error = new Error("Codex CLI requires a supplied transcript or captions.");
    error.status = 422;
    throw error;
  }

  const status = await getCodexStatus();
  if (!status.installed) {
    const error = new Error(
      "Codex CLI is unavailable. Run npm install, or set CODEX_PATH to a standalone Codex CLI launcher.",
    );
    error.status = 503;
    throw error;
  }
  if (!status.authenticated) {
    const error = new Error(
      "Codex CLI is not signed in. Run npm exec codex login and choose Sign in with ChatGPT.",
    );
    error.status = 503;
    throw error;
  }

  const workDirectory = await mkdtemp(resolve(tmpdir(), "clippilot-codex-"));
  const schemaPath = resolve(workDirectory, "clip-analysis.schema.json");
  const outputPath = resolve(workDirectory, "clip-analysis.json");
  try {
    await writeFile(schemaPath, JSON.stringify(analysisSchema), "utf8");
    const result = await runCommand(
      buildCodexArgs({ schemaPath, outputPath, model, reasoningEffort }),
      {
        cwd: workDirectory,
        input: buildAnalysisPrompt({ title, transcript }),
      },
    );
    if (result.code !== 0) {
      const details = (result.stderr || result.stdout).trim().slice(-1_000);
      const error = new Error("Codex CLI analysis failed.");
      error.status = 502;
      error.details = details;
      throw error;
    }
    const output = await readFile(outputPath, "utf8");
    return {
      analysis: parseCodexAnalysis(output, transcript),
      model: model || "Codex CLI default",
      usage: parseCodexUsage(result.stdout),
    };
  } finally {
    await rm(workDirectory, { recursive: true, force: true });
  }
}

let deviceLogin = null;

function cleanTerminalText(value) {
  return String(value).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
}

export function parseDeviceLoginOutput(value) {
  const output = cleanTerminalText(value);
  const urls = output.match(/https:\/\/[^\s<>]+/g) ?? [];
  const verificationUrl =
    urls.find((candidate) => {
      try {
        const host = new URL(candidate).hostname;
        return host === "auth.openai.com" || host.endsWith(".openai.com");
      } catch {
        return false;
      }
    }) ?? null;
  // Current Codex device codes use unequal groups (for example XXXX-XXXXX).
  // Require letters and digits so ordinary hyphenated terminal text is ignored.
  const codeCandidates = output.match(/\b[A-Z0-9]{4,6}(?:-[A-Z0-9]{4,6}){1,2}\b/gi) ?? [];
  const userCode =
    codeCandidates.find(
      (candidate) => /[A-Z]/i.test(candidate) && /\d/.test(candidate),
    )?.toUpperCase() ?? null;
  return { verificationUrl, userCode };
}

function deviceLoginSnapshot() {
  if (!deviceLogin) {
    return {
      state: "idle",
      verificationUrl: null,
      userCode: null,
      message: "Start a device sign-in to change the Codex account.",
    };
  }
  return {
    state: deviceLogin.state,
    verificationUrl: deviceLogin.verificationUrl,
    userCode: deviceLogin.userCode,
    message: deviceLogin.message,
    startedAt: deviceLogin.startedAt,
    completedAt: deviceLogin.completedAt,
  };
}

function updateDeviceLoginFromOutput() {
  if (!deviceLogin) return;
  const { verificationUrl, userCode } = parseDeviceLoginOutput(deviceLogin.output);
  if (verificationUrl) deviceLogin.verificationUrl = verificationUrl;
  if (userCode) deviceLogin.userCode = userCode;
  if (deviceLogin.verificationUrl || deviceLogin.userCode) {
    deviceLogin.state = "waiting";
    deviceLogin.message = "Open the verification link and enter the one-time code.";
  }
}

export function startCodexDeviceLogin() {
  if (deviceLogin?.state === "starting" || deviceLogin?.state === "waiting") {
    return deviceLoginSnapshot();
  }
  const { command, prefixArgs } = resolveCodexInvocation();
  const child = spawn(command, [...prefixArgs, "login", "--device-auth"], {
    cwd: projectRoot,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
  deviceLogin = {
    child,
    output: "",
    state: "starting",
    verificationUrl: null,
    userCode: null,
    message: "Starting official Codex device sign-in…",
    startedAt: Date.now(),
    completedAt: null,
  };
  const append = (chunk) => {
    if (!deviceLogin || deviceLogin.child !== child) return;
    deviceLogin.output = `${deviceLogin.output}${chunk}`.slice(-12_000);
    updateDeviceLoginFromOutput();
  };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  const timeout = setTimeout(() => child.kill(), 15 * 60_000);
  child.on("error", (error) => {
    clearTimeout(timeout);
    if (!deviceLogin || deviceLogin.child !== child) return;
    deviceLogin.state = "failed";
    deviceLogin.message = error.message.slice(0, 300);
    deviceLogin.completedAt = Date.now();
  });
  child.on("close", (code) => {
    clearTimeout(timeout);
    if (!deviceLogin || deviceLogin.child !== child) return;
    deviceLogin.state = code === 0 ? "completed" : "failed";
    deviceLogin.message =
      code === 0
        ? "Codex account changed successfully."
        : "Codex device sign-in did not complete. Start it again to retry.";
    deviceLogin.completedAt = Date.now();
  });
  return deviceLoginSnapshot();
}

export async function getCodexDeviceLogin() {
  return {
    ...(await getCodexStatus()),
    deviceLogin: deviceLoginSnapshot(),
  };
}

function jsonResponse(response, status, payload) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 500_000) {
      const error = new Error("Request body exceeds the 500 KB limit.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

export function createCodexServer() {
  const token = process.env.CODEX_CLI_SERVICE_TOKEN?.trim();
  if (!token || token.length < 24) {
    throw new Error("CODEX_CLI_SERVICE_TOKEN must contain at least 24 characters.");
  }
  return createServer(async (request, response) => {
    try {
      if (request.headers.authorization !== `Bearer ${token}`) {
        return jsonResponse(response, 401, { error: "Unauthorized." });
      }
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/health") {
        const status = await getCodexStatus();
        return jsonResponse(response, status.installed && status.authenticated ? 200 : 503, status);
      }
      if (request.method === "POST" && url.pathname === "/analyze") {
        const result = await runCodexAnalysis(await readJson(request));
        return jsonResponse(response, 200, result);
      }
      if (request.method === "GET" && url.pathname === "/auth/device") {
        return jsonResponse(response, 200, await getCodexDeviceLogin());
      }
      if (request.method === "POST" && url.pathname === "/auth/device") {
        return jsonResponse(response, 202, {
          ...(await getCodexStatus()),
          deviceLogin: startCodexDeviceLogin(),
        });
      }
      return jsonResponse(response, 404, { error: "Not found." });
    } catch (error) {
      return jsonResponse(response, error?.status ?? 500, {
        error: error instanceof Error ? error.message : "Codex CLI service failed.",
        ...(error?.details ? { details: String(error.details) } : {}),
      });
    }
  });
}

async function main() {
  if (process.argv.includes("--check")) {
    const status = await getCodexStatus();
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    if (!status.installed || !status.authenticated) process.exitCode = 1;
    return;
  }
  const host = process.env.CODEX_CLI_SERVICE_HOST?.trim() || "127.0.0.1";
  const port = integerEnv("CODEX_CLI_SERVICE_PORT", 4319);
  const server = createCodexServer();
  server.listen(port, host, () => {
    process.stdout.write(`ClipPilot Codex CLI service listening on http://${host}:${port}\n`);
  });
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
