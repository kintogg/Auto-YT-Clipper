import { optionalEnv, requireEnv } from "./env";
import { ApiError } from "./http";

export type DownloadStatus =
  | "queued"
  | "downloading"
  | "uploading"
  | "completed"
  | "failed";

export type DownloadJobRecord = {
  id: string;
  owner_id: string;
  source_id: string;
  source_url: string;
  status: DownloadStatus;
  progress_percent: number;
  media_object_key: string | null;
  media_filename: string | null;
  media_content_type: string | null;
  media_size_bytes: number | null;
  captions_object_key: string | null;
  captions_filename: string | null;
  error_message: string | null;
  created_at: number;
  updated_at: number;
};

export function validateSingleYouTubeUrl(value: unknown): string {
  let url: URL;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    throw new ApiError(400, "Enter a valid YouTube video URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ApiError(400, "The YouTube URL must use http or https.");
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const isYouTube = host === "youtube.com" || host === "m.youtube.com";
  const isShort = host === "youtu.be";
  if (!isYouTube && !isShort) {
    throw new ApiError(400, "Only a user-supplied YouTube video URL is accepted.");
  }
  if (url.searchParams.has("list") || url.pathname.startsWith("/playlist")) {
    throw new ApiError(
      400,
      "Playlists are not supported. Submit one permitted video at a time.",
    );
  }
  const id = isShort
    ? url.pathname.split("/").filter(Boolean)[0]
    : url.pathname === "/watch"
      ? url.searchParams.get("v")
      : url.pathname.match(/^\/(?:shorts|live|embed)\/([^/?]+)/)?.[1];
  if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    throw new ApiError(400, "The URL does not identify a single YouTube video.");
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
}

export function publicDownloadJob(job: DownloadJobRecord) {
  return {
    id: job.id,
    sourceId: job.source_id,
    sourceUrl: job.source_url,
    status: job.status,
    progressPercent: job.progress_percent,
    media:
      job.media_object_key
        ? {
            filename: job.media_filename,
            contentType: job.media_content_type,
            sizeBytes: job.media_size_bytes,
          }
        : null,
    captions:
      job.captions_object_key
        ? { filename: job.captions_filename }
        : null,
    error: job.error_message,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
  };
}

export function validateServiceAuthorization(request: Request): void {
  const expected = requireEnv("YTDLP_SERVICE_TOKEN");
  const authorization = request.headers.get("authorization") ?? "";
  const actual = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  const expectedBytes = new TextEncoder().encode(expected);
  const actualBytes = new TextEncoder().encode(actual);
  let mismatch = expectedBytes.length ^ actualBytes.length;
  const length = Math.max(expectedBytes.length, actualBytes.length);
  for (let index = 0; index < length; index += 1) {
    mismatch |=
      (expectedBytes[index] ?? 0) ^ (actualBytes[index] ?? 0);
  }
  if (mismatch !== 0) throw new ApiError(401, "Invalid downloader service token.");
}

export async function dispatchDownload(input: {
  jobId: string;
  sourceUrl: string;
  callbackBaseUrl: string;
  downloadWindow?: {
    startSeconds: number;
    endSeconds: number;
    liveFromStart?: boolean;
  };
  randomThirtyMinuteWindow?: boolean;
}): Promise<void> {
  const serviceUrl = requireEnv("YTDLP_SERVICE_URL").replace(/\/$/, "");
  const token = requireEnv("YTDLP_SERVICE_TOKEN");
  const maxBytes = Number(optionalEnv("YTDLP_MAX_BYTES") ?? 5_000_000_000);
  let response: Response;
  try {
    response = await fetch(`${serviceUrl}/jobs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jobId: input.jobId,
        sourceUrl: input.sourceUrl,
        maxBytes,
        callbackEventsUrl: `${input.callbackBaseUrl}/api/downloads/${input.jobId}/events`,
        callbackCompleteUrl: `${input.callbackBaseUrl}/api/downloads/${input.jobId}/complete`,
        callbackToken: token,
        downloadWindow: input.downloadWindow,
        randomThirtyMinuteWindow: input.randomThirtyMinuteWindow !== false,
      }),
    });
  } catch {
    throw new ApiError(
      502,
      "The yt-dlp service is unreachable. Start or configure the downloader sidecar.",
    );
  }
  if (!response.ok) {
    const details = await response.text();
    throw new ApiError(
      502,
      "The yt-dlp service could not accept this download job.",
      details.slice(0, 500),
    );
  }
}
