import type { ClipAnalysis, ClipMoment } from "./openrouter";

function timestamp(seconds: number, separator: "," | "."): string {
  const safe = Math.max(0, seconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const wholeSeconds = Math.floor(safe % 60);
  const milliseconds = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}${separator}${String(milliseconds).padStart(3, "0")}`;
}

function captionCues(
  moment: ClipMoment,
  relative: boolean,
): Array<{ start: number; end: number; text: string }> {
  const lines = moment.captionLines.length ? moment.captionLines : [moment.hook];
  const duration = moment.endSeconds - moment.startSeconds;
  const cueDuration = duration / lines.length;
  return lines.map((line, index) => {
    const base = relative ? 0 : moment.startSeconds;
    return {
      start: base + cueDuration * index,
      end: base + cueDuration * (index + 1),
      text: line.trim(),
    };
  });
}

export function createSrt(moment: ClipMoment, relative = true): string {
  return captionCues(moment, relative)
    .map(
      (cue, index) =>
        `${index + 1}\n${timestamp(cue.start, ",")} --> ${timestamp(cue.end, ",")}\n${cue.text}\n`,
    )
    .join("\n");
}

export function createVtt(moment: ClipMoment, relative = true): string {
  const cues = captionCues(moment, relative)
    .map(
      (cue) =>
        `${timestamp(cue.start, ".")} --> ${timestamp(cue.end, ".")}\n${cue.text}\n`,
    )
    .join("\n");
  return `WEBVTT\n\n${cues}`;
}

export function createClipPlan(input: {
  jobId: string;
  sourceId: string;
  sourceTitle: string;
  sourceType: string;
  analysis: ClipAnalysis;
}) {
  return {
    version: 1,
    jobId: input.jobId,
    source: {
      id: input.sourceId,
      title: input.sourceTitle,
      type: input.sourceType,
    },
    output: {
      aspectRatio: "9:16",
      width: 1080,
      height: 1920,
      videoCodec: "h264",
      audioCodec: "aac",
      captionFormats: ["srt", "vtt"],
    },
    summary: input.analysis.summary,
    moments: input.analysis.moments.map((moment, index) => ({
      ...moment,
      index,
      durationSeconds: Number(
        (moment.endSeconds - moment.startSeconds).toFixed(3),
      ),
      artifactStem: `clip-${String(index + 1).padStart(2, "0")}`,
    })),
    generatedAt: new Date().toISOString(),
  };
}
