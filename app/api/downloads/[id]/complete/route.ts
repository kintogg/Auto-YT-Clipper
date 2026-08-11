import { ensureDatabase, getD1, getMediaBucket } from "@/lib/server/db";
import { optionalEnv } from "@/lib/server/env";
import { ApiError, apiErrorResponse, json } from "@/lib/server/http";
import {
  type DownloadJobRecord,
  validateServiceAuthorization,
} from "@/lib/server/ytdlp";

type ArtifactKind = "media" | "captions";

type ArtifactMetadata = {
  kind: ArtifactKind;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

type UploadedPartInput = {
  partNumber: number;
  etag: string;
};

const maxChunkBytes = 5 * 1024 * 1024;
const maxCaptionBytes = 10_000_000;

function safeFilename(value: unknown): string {
  const filename = String(value ?? "").slice(0, 255);
  const safe = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!safe || safe === "." || safe === "..") {
    throw new ApiError(400, "The artifact filename is invalid.");
  }
  return safe;
}

function parseArtifact(value: unknown): ArtifactMetadata {
  const input = (value ?? {}) as Partial<ArtifactMetadata>;
  const kind = input.kind;
  if (kind !== "media" && kind !== "captions") {
    throw new ApiError(400, "The artifact kind is invalid.");
  }
  const contentType = String(input.contentType ?? "").slice(0, 150);
  if (
    kind === "media" &&
    !/^(video|audio)\//.test(contentType)
  ) {
    throw new ApiError(415, "The downloaded artifact is not video or audio.");
  }
  if (
    kind === "captions" &&
    !/^(text\/|application\/x-subrip)/.test(contentType)
  ) {
    throw new ApiError(415, "The downloaded captions type is invalid.");
  }
  const sizeBytes = Number(input.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new ApiError(400, "The artifact size is invalid.");
  }
  const maxMediaBytes = Number(optionalEnv("YTDLP_MAX_BYTES") ?? 5_000_000_000);
  const limit = kind === "media" ? maxMediaBytes : maxCaptionBytes;
  if (!Number.isFinite(limit) || sizeBytes > limit) {
    throw new ApiError(
      413,
      kind === "media"
        ? "Downloaded media exceeds the configured limit."
        : "Downloaded captions exceed the 10 MB limit.",
    );
  }
  return {
    kind,
    filename: safeFilename(input.filename),
    contentType,
    sizeBytes,
  };
}

function artifactKey(job: DownloadJobRecord, artifact: ArtifactMetadata) {
  const ownerKey = job.owner_id.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${ownerKey}/downloads/${job.id}/${artifact.filename}`;
}

async function getDownloadJob(id: string) {
  await ensureDatabase();
  const job = await getD1()
    .prepare("SELECT * FROM download_jobs WHERE id = ? LIMIT 1")
    .bind(id)
    .first<DownloadJobRecord>();
  if (!job) throw new ApiError(404, "Download job not found.");
  return job;
}

async function beginUpload(job: DownloadJobRecord, request: Request) {
  const artifact = parseArtifact(await request.json());
  const upload = await getMediaBucket().createMultipartUpload(
    artifactKey(job, artifact),
    {
      httpMetadata: { contentType: artifact.contentType },
      customMetadata: {
        downloadJobId: job.id,
        sourceId: job.source_id,
        artifactKind: artifact.kind,
      },
    },
  );
  return json({ uploadId: upload.uploadId });
}

async function uploadPart(
  job: DownloadJobRecord,
  request: Request,
  url: URL,
) {
  if (!request.body) throw new ApiError(400, "The upload chunk is empty.");
  const contentLength = Number(request.headers.get("content-length"));
  if (
    !Number.isSafeInteger(contentLength) ||
    contentLength <= 0 ||
    contentLength > maxChunkBytes
  ) {
    throw new ApiError(413, "Upload chunks must be 5 MiB or smaller.");
  }
  const artifact = parseArtifact({
    kind: url.searchParams.get("kind"),
    filename: url.searchParams.get("filename"),
    contentType: url.searchParams.get("contentType"),
    sizeBytes: url.searchParams.get("sizeBytes"),
  });
  const uploadId = url.searchParams.get("uploadId") ?? "";
  const partNumber = Number(url.searchParams.get("partNumber"));
  if (!uploadId || !Number.isSafeInteger(partNumber) || partNumber < 1) {
    throw new ApiError(400, "The multipart upload reference is invalid.");
  }
  const upload = getMediaBucket().resumeMultipartUpload(
    artifactKey(job, artifact),
    uploadId,
  );
  const part = await upload.uploadPart(partNumber, request.body);
  return json({ partNumber: part.partNumber, etag: part.etag });
}

async function completeUpload(job: DownloadJobRecord, request: Request) {
  const body = (await request.json()) as {
    artifact?: unknown;
    uploadId?: unknown;
    parts?: unknown;
  };
  const artifact = parseArtifact(body.artifact);
  const uploadId = String(body.uploadId ?? "");
  if (!uploadId || !Array.isArray(body.parts) || body.parts.length === 0) {
    throw new ApiError(400, "The multipart completion payload is invalid.");
  }
  const parts = body.parts.map((value): UploadedPartInput => {
    const part = value as Partial<UploadedPartInput>;
    if (
      !Number.isSafeInteger(part.partNumber) ||
      Number(part.partNumber) < 1 ||
      typeof part.etag !== "string" ||
      !part.etag
    ) {
      throw new ApiError(400, "The uploaded part list is invalid.");
    }
    return { partNumber: Number(part.partNumber), etag: part.etag };
  });
  const upload = getMediaBucket().resumeMultipartUpload(
    artifactKey(job, artifact),
    uploadId,
  );
  await upload.complete(parts);
  return json({ ok: true });
}

async function finalizeDownload(job: DownloadJobRecord, request: Request) {
  if (job.status === "completed") {
    return json({ ok: true, duplicate: true, sourceId: job.source_id });
  }
  const body = (await request.json()) as {
    media?: unknown;
    captions?: unknown;
  };
  const media = parseArtifact(body.media);
  if (media.kind !== "media") {
    throw new ApiError(400, "The completed media artifact is invalid.");
  }
  const captions = body.captions ? parseArtifact(body.captions) : null;
  if (captions && captions.kind !== "captions") {
    throw new ApiError(400, "The completed captions artifact is invalid.");
  }
  const bucket = getMediaBucket();
  const mediaKey = artifactKey(job, media);
  const mediaObject = await bucket.head(mediaKey);
  if (!mediaObject || mediaObject.size !== media.sizeBytes) {
    throw new ApiError(409, "The uploaded media is incomplete.");
  }
  const captionsKey = captions ? artifactKey(job, captions) : null;
  if (captions && captionsKey) {
    const captionsObject = await bucket.head(captionsKey);
    if (!captionsObject || captionsObject.size !== captions.sizeBytes) {
      throw new ApiError(409, "The uploaded captions are incomplete.");
    }
  }

  const db = getD1();
  const now = Date.now();
  const statements = [
    db
      .prepare(
        `UPDATE sources SET media_object_key = ?, media_filename = ?,
          media_content_type = ?, media_size_bytes = ?, updated_at = ?
         WHERE id = ? AND owner_id = ?`,
      )
      .bind(
        mediaKey,
        media.filename,
        media.contentType,
        media.sizeBytes,
        now,
        job.source_id,
        job.owner_id,
      ),
    db
      .prepare(
        `UPDATE download_jobs SET status = 'completed', progress_percent = 100,
          media_object_key = ?, media_filename = ?, media_content_type = ?,
          media_size_bytes = ?, captions_object_key = ?,
          captions_filename = ?, error_message = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        mediaKey,
        media.filename,
        media.contentType,
        media.sizeBytes,
        captionsKey,
        captions?.filename ?? null,
        now,
        job.id,
      ),
  ];
  if (captions && captionsKey) {
    statements.push(
      db
        .prepare(
          `INSERT INTO source_transcripts (
            source_id, owner_id, object_key, filename, content_type, created_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(source_id) DO UPDATE SET
            object_key = excluded.object_key,
            filename = excluded.filename,
            content_type = excluded.content_type,
            created_at = excluded.created_at`,
        )
        .bind(
          job.source_id,
          job.owner_id,
          captionsKey,
          captions.filename,
          captions.contentType,
          now,
        ),
    );
  }
  await db.batch(statements);
  return json({ ok: true, sourceId: job.source_id });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    validateServiceAuthorization(request);
    const { id } = await context.params;
    const job = await getDownloadJob(id);
    const phase = new URL(request.url).searchParams.get("phase");
    if (phase === "begin") return await beginUpload(job, request);
    if (phase === "complete") return await completeUpload(job, request);
    if (phase === "finalize") return await finalizeDownload(job, request);
    throw new ApiError(400, "The multipart upload phase is invalid.");
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    validateServiceAuthorization(request);
    const { id } = await context.params;
    const job = await getDownloadJob(id);
    const url = new URL(request.url);
    if (url.searchParams.get("phase") !== "part") {
      throw new ApiError(400, "The multipart upload phase is invalid.");
    }
    return await uploadPart(job, request, url);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
