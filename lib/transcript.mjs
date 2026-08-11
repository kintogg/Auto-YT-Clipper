function decodeText(value) {
  return String(value)
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replace(/\s+/g, " ")
    .trim();
}

function seconds(value) {
  const parts = String(value).replace(",", ".").split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

function wordsInInterval(text, start, end) {
  const words = decodeText(text).split(/\s+/).filter(Boolean);
  const duration = Math.max(0.08, end - start);
  return words.map((textValue, index) => ({
    text: textValue,
    start: start + (duration * index) / words.length,
    end: start + (duration * (index + 1)) / words.length,
  }));
}

function parseCaptionWords(input) {
  const words = [];
  for (const block of String(input).replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = block.split("\n").filter(Boolean);
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const timing = lines[timingIndex].match(
      /((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/,
    );
    if (!timing) continue;
    const cueStart = seconds(timing[1]);
    const cueEnd = seconds(timing[2]);
    if (cueStart === null || cueEnd === null || cueEnd <= cueStart) continue;
    const contentLines = lines.slice(timingIndex + 1);
    const timestamped = contentLines.filter((line) =>
      /<(?:\d{1,2}:)?\d{2}:\d{2}\.\d{3}>/.test(line),
    );
    if (!timestamped.length && cueEnd - cueStart <= 0.05) continue;
    const content = (timestamped.length ? timestamped : contentLines).join(" ");
    const marker = /<((?:\d{1,2}:)?\d{2}:\d{2}\.\d{3})>/g;
    let segmentStart = cueStart;
    let textStart = 0;
    let match;
    while ((match = marker.exec(content))) {
      const segmentEnd = seconds(match[1]) ?? segmentStart;
      words.push(
        ...wordsInInterval(
          content.slice(textStart, match.index),
          segmentStart,
          segmentEnd,
        ),
      );
      segmentStart = segmentEnd;
      textStart = marker.lastIndex;
    }
    words.push(...wordsInInterval(content.slice(textStart), segmentStart, cueEnd));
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

function timestamp(value) {
  const whole = Math.max(0, Math.floor(value));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  return [hours, minutes, secs].map((part) => String(part).padStart(2, "0")).join(":");
}

function captionTimestamp(value) {
  const milliseconds = Math.max(0, Math.round(value * 1000));
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const secs = Math.floor((milliseconds % 60_000) / 1000);
  const millis = milliseconds % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

export function sliceCaptionWindow(input, startSeconds, endSeconds) {
  const source = String(input).replace(/\r/g, "").trim();
  if (!source || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds) {
    return "";
  }
  const output = ["WEBVTT"];
  for (const block of source.split(/\n{2,}/)) {
    const lines = block.split("\n").filter(Boolean);
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const timing = lines[timingIndex].match(
      /((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})(.*)$/,
    );
    if (!timing) continue;
    const cueStart = seconds(timing[1]);
    const cueEnd = seconds(timing[2]);
    if (cueStart === null || cueEnd === null || cueEnd <= startSeconds || cueStart >= endSeconds) continue;
    const shiftedStart = Math.max(0, cueStart - startSeconds);
    const shiftedEnd = Math.min(endSeconds, cueEnd) - startSeconds;
    lines[timingIndex] = `${captionTimestamp(shiftedStart)} --> ${captionTimestamp(shiftedEnd)}${timing[3] ?? ""}`;
    for (let index = timingIndex + 1; index < lines.length; index += 1) {
      lines[index] = lines[index].replace(
        /<((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})>/g,
        (marker, timeValue) => {
          const markerSeconds = seconds(timeValue);
          if (markerSeconds === null) return marker;
          return `<${captionTimestamp(Math.max(0, markerSeconds - startSeconds))}>`;
        },
      );
    }
    output.push(lines.join("\n"));
  }
  return `${output.join("\n\n")}\n`;
}

export function normalizeTranscriptForAi(input, maxCharacters = 120_000) {
  const source = String(input).trim();
  if (!source) return "";
  if (!/^WEBVTT\b/m.test(source) && !/-->/.test(source)) {
    return source.slice(0, maxCharacters);
  }
  const words = parseCaptionWords(source);
  if (!words.length) return source.slice(0, maxCharacters);
  const groups = [];
  let group = [];
  for (const word of words) {
    const previous = group.at(-1);
    const shouldBreak =
      group.length >= 12 ||
      (previous && word.start - previous.end > 0.8) ||
      (group.length && word.end - group[0].start > 6) ||
      (previous && /[.!?]$/.test(previous.text));
    if (shouldBreak) {
      groups.push(group);
      group = [];
    }
    group.push(word);
  }
  if (group.length) groups.push(group);
  return groups
    .map((items) => `[${timestamp(items[0].start)}] ${items.map((word) => word.text).join(" ")}`)
    .join("\n")
    .slice(0, maxCharacters);
}

function bracketTimestampSeconds(value) {
  const parts = String(value).split(":").map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
    return null;
  }
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

export function splitTranscriptWindows(
  input,
  windowSeconds = 30 * 60,
  maxCharactersPerWindow = 120_000,
) {
  const source = String(input).trim();
  if (!source) return [];
  const lines = source.split(/\r?\n/).filter(Boolean);
  const windows = new Map();
  let foundTimestamp = false;
  for (const line of lines) {
    const match = line.match(/^\[(\d{2}:\d{2}:\d{2})\]/);
    const secondsValue = match ? bracketTimestampSeconds(match[1]) : null;
    if (secondsValue !== null) foundTimestamp = true;
    const index = secondsValue === null ? 0 : Math.floor(secondsValue / windowSeconds);
    const current = windows.get(index) ?? [];
    current.push(line);
    windows.set(index, current);
  }
  if (!foundTimestamp) {
    const chunks = [];
    for (let offset = 0; offset < source.length; offset += maxCharactersPerWindow) {
      chunks.push(source.slice(offset, offset + maxCharactersPerWindow));
    }
    return chunks;
  }
  return [...windows.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, items]) => items.join("\n").slice(0, maxCharactersPerWindow))
    .filter(Boolean);
}
