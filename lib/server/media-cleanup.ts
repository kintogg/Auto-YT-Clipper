import { ensureDatabase, getD1, getMediaBucket } from "./db";

type ArtifactRecord = {
  media_object_key?: string | null;
  captions_object_key?: string | null;
  transcript_object_key?: string | null;
  object_key?: string | null;
  media_size_bytes?: number | null;
};

export function isTerminalTranscriptFailure(value: unknown): boolean {
  return /(requires a supplied transcript or captions|longer transcript is required|transcript or captions (?:are|is) unavailable|did not provide.*captions|no transcript or captions)/i.test(
    String(value ?? ""),
  );
}

export async function cleanupSourceArtifacts(
  sourceId: string,
  ownerId: string,
): Promise<{ deletedObjects: number; releasedBytes: number }> {
  await ensureDatabase();
  const db = getD1();
  const source = await db
    .prepare(
      `SELECT media_object_key, media_size_bytes FROM sources
       WHERE id = ? AND owner_id = ? LIMIT 1`,
    )
    .bind(sourceId, ownerId)
    .first<ArtifactRecord>();
  if (!source) return { deletedObjects: 0, releasedBytes: 0 };
  const downloads = await db
    .prepare(
      `SELECT media_object_key, captions_object_key FROM download_jobs
       WHERE source_id = ? AND owner_id = ?`,
    )
    .bind(sourceId, ownerId)
    .all<ArtifactRecord>();
  const transcripts = await db
    .prepare(
      `SELECT object_key FROM source_transcripts
       WHERE source_id = ? AND owner_id = ?`,
    )
    .bind(sourceId, ownerId)
    .all<ArtifactRecord>();
  const jobs = await db
    .prepare(
      `SELECT transcript_object_key FROM analysis_jobs
       WHERE source_id = ? AND owner_id = ?`,
    )
    .bind(sourceId, ownerId)
    .all<ArtifactRecord>();
  const objectKeys = new Set<string>();
  const add = (value: string | null | undefined) => {
    if (value) objectKeys.add(value);
  };
  add(source.media_object_key);
  for (const row of downloads.results) {
    add(row.media_object_key);
    add(row.captions_object_key);
  }
  for (const row of transcripts.results) add(row.object_key);
  for (const row of jobs.results) add(row.transcript_object_key);
  if (objectKeys.size > 0) await getMediaBucket().delete([...objectKeys]);
  await db.batch([
    db
      .prepare(
        `UPDATE sources SET media_object_key = NULL, media_filename = NULL,
          media_content_type = NULL, media_size_bytes = NULL, updated_at = ?
         WHERE id = ? AND owner_id = ?`,
      )
      .bind(Date.now(), sourceId, ownerId),
    db
      .prepare(
        `UPDATE download_jobs SET media_object_key = NULL, media_filename = NULL,
          media_content_type = NULL, media_size_bytes = NULL,
          captions_object_key = NULL, captions_filename = NULL
         WHERE source_id = ? AND owner_id = ?`,
      )
      .bind(sourceId, ownerId),
    db
      .prepare("DELETE FROM source_transcripts WHERE source_id = ? AND owner_id = ?")
      .bind(sourceId, ownerId),
    db
      .prepare(
        `UPDATE analysis_jobs SET transcript_object_key = NULL
         WHERE source_id = ? AND owner_id = ?`,
      )
      .bind(sourceId, ownerId),
  ]);
  return {
    deletedObjects: objectKeys.size,
    releasedBytes: Math.max(0, Number(source.media_size_bytes) || 0),
  };
}
