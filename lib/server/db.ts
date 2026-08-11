import { runtimeEnv } from "./env";

let initialization: Promise<void> | null = null;

export function getD1(): D1Database {
  const database = runtimeEnv().DB;
  if (!database) {
    throw new Error(
      "Cloudflare D1 binding DB is unavailable. Set d1 to DB and configure the binding.",
    );
  }
  return database;
}

export function getMediaBucket(): R2Bucket {
  const bucket = runtimeEnv().MEDIA;
  if (!bucket) {
    throw new Error(
      "Cloudflare R2 binding MEDIA is unavailable. Set r2 to MEDIA and configure the binding.",
    );
  }
  return bucket;
}

export async function ensureDatabase(): Promise<void> {
  if (!initialization) {
    initialization = initializeDatabase().catch((error) => {
      initialization = null;
      throw error;
    });
  }
  return initialization;
}

async function initializeDatabase(): Promise<void> {
  const db = getD1();
  const statements = [
    `CREATE TABLE IF NOT EXISTS app_settings (
      owner_id TEXT PRIMARY KEY NOT NULL,
      ai_provider TEXT NOT NULL CHECK(ai_provider IN ('openrouter', 'gemini', 'codex')),
      ai_provider_v2 TEXT CHECK(ai_provider_v2 IN ('openrouter', 'gemini', 'codex')),
      ai_mode TEXT NOT NULL DEFAULT 'lite' CHECK(ai_mode IN ('lite', 'quality')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN ('reference_url', 'direct_media_url', 'uploaded_media')),
      source_url TEXT,
      dedupe_key TEXT,
      title TEXT NOT NULL,
      permission_basis TEXT NOT NULL CHECK(permission_basis IN ('owned', 'licensed', 'explicit_permission')),
      permission_note TEXT NOT NULL,
      media_object_key TEXT,
      media_filename TEXT,
      media_content_type TEXT,
      media_size_bytes INTEGER,
      permission_recorded_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS sources_owner_idx ON sources (owner_id)`,
    `CREATE TABLE IF NOT EXISTS analysis_jobs (
      id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued', 'processing', 'completed', 'failed')),
      transcript_source TEXT,
      transcript_object_key TEXT,
      ai_provider TEXT CHECK(ai_provider IN ('openrouter', 'gemini', 'codex')),
      ai_provider_v2 TEXT CHECK(ai_provider_v2 IN ('openrouter', 'gemini', 'codex')),
      openrouter_model TEXT,
      usage_json TEXT,
      result_json TEXT,
      error_message TEXT,
      render_status TEXT CHECK(render_status IN ('queued', 'rendering', 'uploading', 'completed', 'failed')),
      render_result_json TEXT,
      render_error_message TEXT,
      render_updated_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS analysis_jobs_owner_idx ON analysis_jobs (owner_id)`,
    `CREATE INDEX IF NOT EXISTS analysis_jobs_source_idx ON analysis_jobs (source_id)`,
    `CREATE TABLE IF NOT EXISTS source_transcripts (
      source_id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL,
      object_key TEXT NOT NULL,
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS channel_watchlist (
      id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      channel_title TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_seen_video_id TEXT,
      last_checked_at INTEGER,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS channel_watchlist_owner_idx
      ON channel_watchlist (owner_id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS channel_watchlist_owner_channel_unique
      ON channel_watchlist (owner_id, channel_id)`,
    `CREATE TABLE IF NOT EXISTS download_jobs (
      id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_url TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued', 'downloading', 'uploading', 'completed', 'failed')),
      progress_percent INTEGER NOT NULL DEFAULT 0,
      media_object_key TEXT,
      media_filename TEXT,
      media_content_type TEXT,
      media_size_bytes INTEGER,
      captions_object_key TEXT,
      captions_filename TEXT,
      error_message TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS download_jobs_owner_idx ON download_jobs (owner_id)`,
    `CREATE INDEX IF NOT EXISTS download_jobs_source_idx ON download_jobs (source_id)`,
    `CREATE INDEX IF NOT EXISTS download_jobs_status_idx ON download_jobs (status)`,
  ];

  await db.batch(statements.map((statement) => db.prepare(statement)));
  await db
    .prepare("ALTER TABLE sources ADD COLUMN dedupe_key TEXT")
    .run()
    .catch((error) => {
      if (!String(error).toLowerCase().includes("duplicate column")) throw error;
    });
  await db
    .prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS sources_owner_dedupe_unique ON sources (owner_id, dedupe_key)",
    )
    .run();
  await db
    .prepare(
      "ALTER TABLE app_settings ADD COLUMN ai_mode TEXT NOT NULL DEFAULT 'lite' CHECK(ai_mode IN ('lite', 'quality'))",
    )
    .run()
    .catch((error) => {
      if (!String(error).toLowerCase().includes("duplicate column")) throw error;
    });
  await db
    .prepare(
      "ALTER TABLE app_settings ADD COLUMN ai_provider_v2 TEXT CHECK(ai_provider_v2 IN ('openrouter', 'gemini', 'codex'))",
    )
    .run()
    .catch((error) => {
      if (!String(error).toLowerCase().includes("duplicate column")) throw error;
    });
  await db
    .prepare(
      "ALTER TABLE analysis_jobs ADD COLUMN ai_provider_v2 TEXT CHECK(ai_provider_v2 IN ('openrouter', 'gemini', 'codex'))",
    )
    .run()
    .catch((error) => {
      if (!String(error).toLowerCase().includes("duplicate column")) throw error;
    });
  await db
    .prepare("ALTER TABLE analysis_jobs ADD COLUMN usage_json TEXT")
    .run()
    .catch((error) => {
      if (!String(error).toLowerCase().includes("duplicate column")) throw error;
    });
  for (const statement of [
    "ALTER TABLE analysis_jobs ADD COLUMN render_status TEXT CHECK(render_status IN ('queued', 'rendering', 'uploading', 'completed', 'failed'))",
    "ALTER TABLE analysis_jobs ADD COLUMN render_result_json TEXT",
    "ALTER TABLE analysis_jobs ADD COLUMN render_error_message TEXT",
    "ALTER TABLE analysis_jobs ADD COLUMN render_updated_at INTEGER",
  ]) {
    await db.prepare(statement).run().catch((error) => {
      if (!String(error).toLowerCase().includes("duplicate column")) throw error;
    });
  }
}
