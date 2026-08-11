#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function pad(value, width = 2) {
  return String(value).padStart(width, "0");
}

function resolveCodexInvocation() {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const configured = process.env.CODEX_PATH?.trim();
  const launcher =
    configured ||
    resolve(projectRoot, "node_modules", "@openai", "codex", "bin", "codex.js");
  if (extname(launcher).toLowerCase() === ".js") {
    return { command: process.execPath, prefixArgs: [launcher] };
  }
  return { command: launcher, prefixArgs: [] };
}

export function buildCodexCaptionDetectionArgs({
  framePaths,
  schemaPath,
  outputPath,
  model,
  reasoningEffort,
}) {
  const prompt = [
    "Inspect only the attached chronological frames from one video clip.",
    "Return hasBurnedCaptions=true only if at least two frames contain changing spoken-word subtitle phrases in a consistent on-video position.",
    "Pay special attention to the lower half and bottom safe area, where creator subtitles commonly appear.",
    "Return false for game HUD text, chat, watermarks, logos, signs, menus, titles, static meme text, and YouTube controls.",
    "Do not run commands, browse, or read any other files. Return only the schema JSON.",
  ].join(" ");
  const args = [
    "exec",
    "--ephemeral",
    "--sandbox",
    "read-only",
    "--ignore-user-config",
    "--skip-git-repo-check",
    "--output-schema",
    schemaPath,
    "--output-last-message",
    outputPath,
    prompt,
  ];
  for (const framePath of framePaths) args.push("--image", framePath);
  if (model?.trim()) args.push("--model", model.trim());
  if (reasoningEffort?.trim()) {
    args.push("--config", `model_reasoning_effort=${JSON.stringify(reasoningEffort.trim())}`);
  }
  return args;
}

async function detectBurnedCaptionsWithCodex(framePaths, sampleDirectory) {
  const schemaPath = join(sampleDirectory, "caption-detection.schema.json");
  const outputPath = join(sampleDirectory, "caption-detection.json");
  await writeFile(
    schemaPath,
    JSON.stringify({
      type: "object",
      additionalProperties: false,
      properties: { hasBurnedCaptions: { type: "boolean" } },
      required: ["hasBurnedCaptions"],
    }),
    "utf8",
  );
  const { command, prefixArgs } = resolveCodexInvocation();
  const result = spawnSync(
    command,
    [
      ...prefixArgs,
      ...buildCodexCaptionDetectionArgs({
        framePaths,
        schemaPath,
        outputPath,
        model: process.env.CODEX_LITE_MODEL || process.env.CODEX_MODEL,
        reasoningEffort:
          process.env.CODEX_LITE_REASONING_EFFORT ||
          process.env.CODEX_REASONING_EFFORT ||
          "low",
      }),
    ],
    {
      cwd: sampleDirectory,
      env: process.env,
      encoding: "utf8",
      timeout: Math.max(
        30_000,
        Number(process.env.CAPTION_DETECTION_TIMEOUT_MS || 180_000),
      ),
      windowsHide: true,
    },
  );
  if (result.status !== 0) {
    if (process.env.CAPTION_DETECTION_DEBUG === "true") {
      process.stderr.write(
        `[caption-detector] Codex failed (${result.status ?? "spawn"}): ${
          result.error?.message || result.stderr || result.stdout || "no output"
        }\n`,
      );
    }
    return false;
  }
  const output = JSON.parse(await readFile(outputPath, "utf8"));
  return output.hasBurnedCaptions === true;
}

function srtTime(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const wholeSeconds = Math.floor(safe % 60);
  const milliseconds = Math.round((safe - Math.floor(safe)) * 1000);
  return `${pad(hours)}:${pad(minutes)}:${pad(wholeSeconds)},${pad(milliseconds, 3)}`;
}

export function createSrt(moment, timedWords = []) {
  if (timedWords.length) {
    return groupCaptionWords(timedWords)
      .map(
        (group, index) =>
          `${index + 1}\n${srtTime(group[0].start)} --> ${srtTime(group.at(-1).end)}\n${group.map((word) => word.text).join(" ")}\n`,
      )
      .join("\n");
  }
  const lines =
    Array.isArray(moment.captionLines) && moment.captionLines.length
      ? moment.captionLines
      : [moment.hook || moment.title || "Clip"];
  const duration = Math.max(0.1, moment.endSeconds - moment.startSeconds);
  const cueDuration = duration / lines.length;
  return lines
    .map(
      (line, index) =>
        `${index + 1}\n${srtTime(cueDuration * index)} --> ${srtTime(cueDuration * (index + 1))}\n${String(line).trim()}\n`,
    )
    .join("\n");
}

function assTime(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remaining = safe % 60;
  return `${hours}:${pad(minutes)}:${remaining.toFixed(2).padStart(5, "0")}`;
}

function assEscape(value) {
  return String(value)
    .replaceAll("\\", "\\\\")
    .replaceAll("{", "\\{")
    .replaceAll("}", "\\}")
    .replaceAll("\n", "\\N");
}

export function createAss(moment, timedWords = []) {
  if (timedWords.length) return createTimedAss(timedWords);
  const lines =
    Array.isArray(moment.captionLines) && moment.captionLines.length
      ? moment.captionLines
      : [moment.hook || moment.title || "Clip"];
  const duration = Math.max(0.1, moment.endSeconds - moment.startSeconds);
  const words = lines.flatMap((line) =>
    String(line).trim().split(/\s+/).filter(Boolean),
  );
  const wordDuration = duration / Math.max(1, words.length);
  return createTimedAss(
    words.map((text, index) => ({
      text,
      start: wordDuration * index,
      end: wordDuration * (index + 1),
    })),
  );
}

function decodeCaptionText(value) {
  return String(value)
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ")
    .replace(/\s+/g, " ")
    .trim();
}

function captionTimestamp(value) {
  const parts = String(value).replace(",", ".").split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

function wordsAcrossInterval(text, start, end) {
  const words = decodeCaptionText(text).split(/\s+/).filter(Boolean);
  const duration = Math.max(0.08, end - start);
  return words.map((word, index) => ({
    text: word,
    start: start + (duration * index) / words.length,
    end: start + (duration * (index + 1)) / words.length,
  }));
}

export function parseTimedCaptions(input) {
  const words = [];
  const blocks = String(input).replace(/\r/g, "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").filter(Boolean);
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const timing = lines[timingIndex].match(
      /((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/,
    );
    if (!timing) continue;
    const cueStart = captionTimestamp(timing[1]);
    const cueEnd = captionTimestamp(timing[2]);
    if (cueStart === null || cueEnd === null || cueEnd <= cueStart) continue;
    const contentLines = lines.slice(timingIndex + 1);
    const timestampedLines = contentLines.filter((line) =>
      /<(?:\d{1,2}:)?\d{2}:\d{2}\.\d{3}>/.test(line),
    );
    if (!timestampedLines.length && cueEnd - cueStart <= 0.05) continue;
    const content = (timestampedLines.length ? timestampedLines : contentLines).join(" ");
    const timestampPattern = /<((?:\d{1,2}:)?\d{2}:\d{2}\.\d{3})>/g;
    const segments = [];
    let segmentStart = cueStart;
    let textStart = 0;
    let match;
    while ((match = timestampPattern.exec(content))) {
      segments.push({
        text: content.slice(textStart, match.index),
        start: segmentStart,
        end: captionTimestamp(match[1]) ?? segmentStart,
      });
      segmentStart = captionTimestamp(match[1]) ?? segmentStart;
      textStart = timestampPattern.lastIndex;
    }
    segments.push({ text: content.slice(textStart), start: segmentStart, end: cueEnd });
    for (const segment of segments) {
      words.push(...wordsAcrossInterval(segment.text, segment.start, segment.end));
    }
  }
  const unique = new Map();
  for (const word of words) {
    const normalized = word.text.toLowerCase().replace(/[^a-z0-9']/g, "");
    if (!normalized) continue;
    const key = `${Math.round(word.start * 20)}:${normalized}`;
    if (!unique.has(key)) unique.set(key, word);
  }
  return [...unique.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

export function captionWordsForMoment(words, moment) {
  return words
    .filter((word) => word.end > moment.startSeconds && word.start < moment.endSeconds)
    .map((word) => ({
      text: word.text,
      start: Math.max(0, word.start - moment.startSeconds),
      end: Math.min(moment.endSeconds - moment.startSeconds, word.end - moment.startSeconds),
    }))
    .filter((word) => word.end > word.start);
}

export function groupCaptionWords(words) {
  const groups = [];
  let group = [];
  for (const word of words) {
    const previous = group.at(-1);
    const shouldBreak =
      group.length >= 4 ||
      (group.length && captionTextUnits([...group, word]) > 24) ||
      (previous && word.start - previous.end > 0.55) ||
      (group.length && word.end - group[0].start > 2.2) ||
      (previous && /[.!?]$/.test(previous.text));
    if (shouldBreak) {
      groups.push(group);
      group = [];
    }
    group.push(word);
  }
  if (group.length) groups.push(group);
  return groups;
}

function captionTextUnits(words) {
  return words
    .map((word) => String(word.text ?? word).toUpperCase())
    .join(" ")
    .split("")
    .reduce((total, character) => {
      if (/[MW@%]/.test(character)) return total + 1.25;
      if (/[I1.,'!:;]/.test(character)) return total + 0.5;
      return total + 1;
    }, 0);
}

export function wrapCaptionWords(words, maximumLineUnits = 14) {
  const lines = [];
  let line = [];
  for (const word of words) {
    if (line.length && captionTextUnits([...line, word]) > maximumLineUnits) {
      lines.push(line);
      line = [];
    }
    line.push(word);
  }
  if (line.length) lines.push(line);
  return lines;
}

function createTimedAss(words) {
  const accentColors = [
    "&H00E631FF&",
    "&H003BFFF5&",
    "&H0045FF6C&",
    "&H00FFDD40&",
  ];
  const events = [];
  groupCaptionWords(words).forEach((group, groupIndex) => {
    group.forEach((word, wordIndex) => {
      const next = group[wordIndex + 1];
      const end = Math.max(word.end, next ? next.start : word.end);
      const text = wrapCaptionWords(group)
        .map((line) =>
          line
            .map((item) => {
              const index = group.indexOf(item);
              return index === wordIndex
                ? `{\\c${accentColors[groupIndex % accentColors.length]}\\fscx108\\fscy108}${assEscape(item.text.toUpperCase())}{\\c&H00FFFFFF&\\fscx100\\fscy100}`
                : assEscape(item.text.toUpperCase());
            })
            .join(" "),
        )
        .join("\\N");
      events.push(
        `Dialogue: 0,${assTime(word.start)},${assTime(end)},Caption,,0,0,0,,{\\an2\\pos(540,1160)\\fad(18,18)}${text}`,
      );
    });
  });
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 1080",
    "PlayResY: 1920",
    "ScaledBorderAndShadow: yes",
    "WrapStyle: 2",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Caption,DejaVu Sans,76,&H00FFFFFF,&H00E631FF,&H00101010,&H90000000,-1,-1,0,0,100,100,-1,0,1,7,4,2,96,96,300,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}

async function loadSourceCaptionWords(input, explicitPath) {
  let captionPath = explicitPath ? resolve(explicitPath) : null;
  if (!captionPath) {
    const mediaPath = resolve(input);
    const stem = basename(mediaPath, extname(mediaPath));
    const candidates = (await readdir(dirname(mediaPath)))
      .filter((name) => /\.(vtt|srt)$/i.test(name))
      .sort((a, b) => Number(b.startsWith(`${stem}.`)) - Number(a.startsWith(`${stem}.`)));
    if (candidates.length) captionPath = join(dirname(mediaPath), candidates[0]);
  }
  if (!captionPath) return { captionPath: null, words: [] };
  return {
    captionPath,
    words: parseTimedCaptions(await readFile(captionPath, "utf8")),
  };
}

export function ffmpegArgs({
  input,
  output,
  subtitle,
  moment,
  burnCaptions,
  sourceDimensions,
  preset = "veryfast",
}) {
  const duration = moment.endSeconds - moment.startSeconds;
  const sourceWidth = Number(sourceDimensions?.width);
  const sourceHeight = Number(sourceDimensions?.height);
  const portraitSource =
    sourceWidth > 0 && sourceHeight > 0 && sourceWidth / sourceHeight <= 0.8;
  const filters = portraitSource
    ? []
    : [
        "split=2[background][foreground]",
        "[background]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=12,scale=1080:1920:flags=bilinear,eq=brightness=-0.28:saturation=0.75[background]",
        "[foreground]scale=1080:1920:force_original_aspect_ratio=decrease[foreground]",
      ];
  let foreground = portraitSource
    ? "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black"
    : "[background][foreground]overlay=(W-w)/2:(H-h)/2";
  if (burnCaptions) {
    const safeSubtitle = resolve(subtitle)
      .replaceAll("\\", "/")
      .replaceAll(":", "\\:")
      .replaceAll("'", "\\'");
    foreground += `,subtitles='${safeSubtitle}'`;
  }
  filters.push(`${foreground},setsar=1`);
  return [
    "-hide_banner",
    "-nostdin",
    "-y",
    "-ss",
    String(moment.startSeconds),
    "-t",
    String(duration),
    "-i",
    input,
    "-vf",
    filters.join(";"),
    "-c:v",
    "libx264",
    "-preset",
    preset,
    "-crf",
    "20",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    output,
  ];
}

export function probeVideoDimensions(input) {
  const result = spawnSync(
    process.env.FFPROBE_PATH || "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height:stream_tags=rotate:stream_side_data=rotation",
      "-of",
      "json",
      resolve(input),
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.status !== 0) return null;
  try {
    const stream = JSON.parse(result.stdout)?.streams?.[0];
    let width = Number(stream?.width);
    let height = Number(stream?.height);
    const rotation = Number(
      stream?.side_data_list?.find((item) => Number.isFinite(Number(item.rotation)))
        ?.rotation ?? stream?.tags?.rotate ?? 0,
    );
    if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
    return width > 0 && height > 0 ? { width, height } : null;
  } catch {
    return null;
  }
}

export function automaticCaptionPolicy(sourceDimensions) {
  const width = Number(sourceDimensions?.width);
  const height = Number(sourceDimensions?.height);
  if (!(width > 0 && height > 0)) return "inspect-unknown";
  return width / height <= 0.8
    ? "inspect-portrait"
    : "always-caption-landscape";
}

export async function deleteRenderedOutput(outputDirectory, output) {
  const renderedPath = resolve(output);
  const relativeOutput = relative(resolve(outputDirectory), renderedPath);
  if (
    !relativeOutput ||
    relativeOutput.startsWith("..") ||
    isAbsolute(relativeOutput)
  ) {
    throw new Error("Refusing to delete a rendered file outside the output directory.");
  }
  await rm(renderedPath, { force: true });
}

export async function detectBurnedCaptions({ input, moment }) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const detector =
    process.env.CAPTION_DETECTOR?.trim().toLowerCase() ||
    (process.env.CODEX_CLI_SERVICE_URL ? "codex" : apiKey ? "gemini" : "none");
  // When visual detection is unavailable, prefer adding requested captions.
  // Treating uncertainty as "captions already exist" silently produced bare clips.
  if (detector === "none") return false;
  const model =
    process.env.GEMINI_LITE_MODEL?.trim() ||
    process.env.GEMINI_MODEL?.trim() ||
    "gemini-3.5-flash-lite";
  const sampleDirectory = await mkdtemp(join(tmpdir(), "clippilot-captions-"));
  try {
    const result = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        String(moment.startSeconds),
        "-t",
        String(moment.endSeconds - moment.startSeconds),
        "-i",
        resolve(input),
        "-vf",
        "fps=1/5,scale=480:-2",
        "-frames:v",
        "6",
        join(sampleDirectory, "frame-%02d.jpg"),
      ],
      { stdio: "ignore" },
    );
    if (result.status !== 0) return false;
    const frameNames = (await readdir(sampleDirectory))
      .filter((name) => name.endsWith(".jpg"))
      .sort();
    if (frameNames.length === 0) return false;
    const framePaths = frameNames.map((name) => join(sampleDirectory, name));
    if (detector === "codex") {
      return await detectBurnedCaptionsWithCodex(framePaths, sampleDirectory);
    }
    if (detector !== "gemini" || !apiKey) return false;
    const parts = [
      {
        text: [
          "Inspect these sampled video frames.",
          "Return hasBurnedCaptions=true only when the creator has already added spoken-word subtitles/captions over the video.",
          "Ignore game HUD text, chat messages, watermarks, titles, menus, and YouTube controls.",
        ].join(" "),
      },
    ];
    for (const frameName of frameNames) {
      parts.push({
        inline_data: {
          mime_type: "image/jpeg",
          data: (await readFile(join(sampleDirectory, frameName))).toString(
            "base64",
          ),
        },
      });
    }
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
            responseJsonSchema: {
              type: "object",
              properties: {
                hasBurnedCaptions: { type: "boolean" },
              },
              required: ["hasBurnedCaptions"],
            },
          },
        }),
      },
    );
    if (!response.ok) return false;
    const payload = await response.json();
    const text = payload.candidates?.[0]?.content?.parts
      ?.map((part) => part.text ?? "")
      .join("");
    if (!text) return false;
    return Boolean(JSON.parse(text).hasBurnedCaptions);
  } catch {
    return false;
  } finally {
    await rm(sampleDirectory, { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}

export function parseArgs(argv) {
  const values = new Map();
  const flags = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) continue;
    if (["--dry-run", "--no-burn", "--upload-youtube", "--no-upload", "--delete-after-upload", "--help"].includes(value)) {
      flags.add(value);
    } else {
      values.set(value, argv[index + 1]);
      index += 1;
    }
  }
  return {
    input: values.get("--input"),
    plan: values.get("--plan"),
    output: values.get("--output"),
    moment: values.has("--moment")
      ? Math.max(0, Number(values.get("--moment")))
      : null,
    captionMode: flags.has("--no-burn")
      ? "never"
      : values.get("--captions") ?? "always",
    preset: values.get("--preset") ?? process.env.FFMPEG_PRESET ?? "veryfast",
    sourceCaptions: values.get("--source-captions"),
    autoUpload:
      !flags.has("--no-upload") &&
      (flags.has("--upload-youtube") ||
        /^(1|true|yes)$/i.test(process.env.CLIPPILOT_AUTO_UPLOAD ?? "")),
    deleteAfterUpload:
      flags.has("--delete-after-upload") ||
      /^(1|true|yes)$/i.test(
        process.env.CLIPPILOT_DELETE_AFTER_UPLOAD ?? "",
      ),
    youtubeVisibility:
      values.get("--youtube-visibility") ??
      process.env.YOUTUBE_VISIBILITY ??
      "private",
    dryRun: flags.has("--dry-run"),
    help: flags.has("--help"),
  };
}

function printHelp() {
  process.stdout.write(
    [
      "ClipPilot local renderer",
      "",
      "Usage:",
      "  npm run render:clips -- --input source.mp4 --plan clip-plan.json --output ./renders",
      "",
      "Options:",
      "  --dry-run  Write caption files and command manifest without running FFmpeg",
      "  --no-burn  Keep captions as sidecar SRT files only",
      "  --captions auto|always|never  Detect existing captions or override",
      "  --preset NAME  FFmpeg x264 preset (default: veryfast)",
      "  --source-captions FILE  VTT/SRT timings used for speech-synced captions",
      "  --upload-youtube  Upload each completed clip from this machine",
      "  --no-upload  Never upload this run, even when automatic upload is configured",
      "  --delete-after-upload  Delete only the rendered MP4 after YouTube confirms upload",
      "  --youtube-visibility private|unlisted|public (default: private)",
      "  --moment N Render only the zero-based clip moment N",
      "  --help     Show this help",
      "",
    ].join("\n"),
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!options.input || !options.plan || !options.output) {
    printHelp();
    process.exitCode = 2;
    return;
  }
  if (!["auto", "always", "never"].includes(options.captionMode)) {
    throw new Error("--captions must be auto, always, or never.");
  }
  if (!/^(ultrafast|superfast|veryfast|faster|fast|medium|slow|slower|veryslow)$/.test(options.preset)) {
    throw new Error("--preset is not a supported x264 preset.");
  }

  const plan = JSON.parse(await readFile(resolve(options.plan), "utf8"));
  if (!Array.isArray(plan.moments) || plan.moments.length === 0) {
    throw new Error("The plan does not contain any clip moments.");
  }
  const moments =
    options.moment === null
      ? plan.moments.map((moment, planIndex) => ({ moment, planIndex }))
      : plan.moments[options.moment]
        ? [{ moment: plan.moments[options.moment], planIndex: options.moment }]
        : [];
  if (moments.length === 0) {
    throw new Error(`The plan does not contain moment ${options.moment}.`);
  }
  const outputDirectory = resolve(options.output);
  await mkdir(outputDirectory, { recursive: true });
  const sourceCaptions = await loadSourceCaptionWords(options.input, options.sourceCaptions);
  const sourceDimensions = probeVideoDimensions(options.input);
  const commands = [];

  for (const [index, selection] of moments.entries()) {
    const { moment, planIndex } = selection;
    if (
      !Number.isFinite(moment.startSeconds) ||
      !Number.isFinite(moment.endSeconds) ||
      moment.endSeconds <= moment.startSeconds
    ) {
      throw new Error(`Clip moment ${index + 1} has invalid timestamps.`);
    }
    const stem =
      moment.artifactStem ?? `clip-${String(index + 1).padStart(2, "0")}`;
    const subtitle = join(outputDirectory, `${stem}.ass`);
    const srt = join(outputDirectory, `${stem}.srt`);
    const output = join(outputDirectory, `${stem}.mp4`);
    const timedWords = captionWordsForMoment(sourceCaptions.words, moment);
    await writeFile(srt, createSrt(moment, timedWords), "utf8");
    await writeFile(subtitle, createAss(moment, timedWords), "utf8");
    const captionDetectionPolicy = automaticCaptionPolicy(sourceDimensions);
    const sourceHasCaptions =
      options.captionMode === "never" ||
      (options.captionMode === "auto" &&
        (captionDetectionPolicy.startsWith("inspect-") &&
            !options.dryRun &&
            await detectBurnedCaptions({ input: options.input, moment })));
    const burnCaptions =
      options.captionMode === "always" ||
      (options.captionMode === "auto" && !sourceHasCaptions);
    const args = ffmpegArgs({
      input: resolve(options.input),
      output,
      subtitle,
      moment,
      burnCaptions,
      sourceDimensions,
      preset: options.preset,
    });
    commands.push({
      command: process.env.FFMPEG_PATH || "ffmpeg",
      args,
      output,
      subtitle,
      srt,
      captionMode: options.captionMode,
      sourceDimensions,
      captionDetectionPolicy,
      sourceHasCaptions,
      burnedCaptions: burnCaptions,
      captionTimingSource: timedWords.length ? sourceCaptions.captionPath : "ai-lines-fallback",
    });

    if (!options.dryRun) {
      const result = spawnSync(process.env.FFMPEG_PATH || "ffmpeg", args, { stdio: "inherit" });
      if (result.error?.code === "ENOENT") {
        throw new Error(
          "FFmpeg is not installed or not on PATH. Install FFmpeg, then rerun the command.",
        );
      }
      if (result.status !== 0) {
        throw new Error(`FFmpeg failed while rendering ${basename(output)}.`);
      }
      if (options.autoUpload) {
        process.stdout.write(`CLIPPILOT_UPLOAD_BEGIN:${stem}\n`);
        const {
          buildUploadMetadata,
          parseUploadArgs,
          uploadToYouTube,
        } = await import("../services/youtube-uploader/cli.mjs");
        const uploadOptions = parseUploadArgs([
          "--file",
          output,
          "--plan",
          resolve(options.plan),
          "--moment",
          String(planIndex),
          "--visibility",
          options.youtubeVisibility,
          ...(process.env.YOUTUBE_HEADLESS === "true" ? ["--headless"] : []),
        ]);
        const metadata = buildUploadMetadata(uploadOptions, plan);
        const upload = await uploadToYouTube(uploadOptions, metadata);
        commands.at(-1).youtubeUpload = upload;
        if (options.deleteAfterUpload) {
          await deleteRenderedOutput(outputDirectory, output);
          commands.at(-1).localVideoDeleted = true;
        }
      }
    }
  }

  await writeFile(
    join(outputDirectory, "render-commands.json"),
    JSON.stringify(commands, null, 2),
    "utf8",
  );
  process.stdout.write(
    `${options.dryRun ? "Prepared" : "Rendered"} ${commands.length} clip artifact${commands.length === 1 ? "" : "s"} in ${outputDirectory}\n`,
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
