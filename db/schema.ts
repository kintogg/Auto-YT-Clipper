import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const appSettings = sqliteTable("app_settings", {
  ownerId: text("owner_id").primaryKey(),
  aiProvider: text("ai_provider", {
    enum: ["openrouter", "gemini", "codex"],
  }).notNull(),
  aiProviderV2: text("ai_provider_v2", {
    enum: ["openrouter", "gemini", "codex"],
  }),
  aiMode: text("ai_mode", { enum: ["lite", "quality"] })
    .notNull()
    .default("lite"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const sources = sqliteTable(
  "sources",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    sourceType: text("source_type", {
      enum: ["reference_url", "direct_media_url", "uploaded_media"],
    }).notNull(),
    sourceUrl: text("source_url"),
    dedupeKey: text("dedupe_key"),
    title: text("title").notNull(),
    permissionBasis: text("permission_basis", {
      enum: ["owned", "licensed", "explicit_permission"],
    }).notNull(),
    permissionNote: text("permission_note").notNull(),
    mediaObjectKey: text("media_object_key"),
    mediaFilename: text("media_filename"),
    mediaContentType: text("media_content_type"),
    mediaSizeBytes: integer("media_size_bytes"),
    permissionRecordedAt: integer("permission_recorded_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("sources_owner_idx").on(table.ownerId),
    uniqueIndex("sources_owner_dedupe_unique").on(table.ownerId, table.dedupeKey),
  ],
);

export const analysisJobs = sqliteTable(
  "analysis_jobs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    sourceId: text("source_id").notNull(),
    status: text("status", {
      enum: ["queued", "processing", "completed", "failed"],
    }).notNull(),
    transcriptSource: text("transcript_source"),
    transcriptObjectKey: text("transcript_object_key"),
    aiProvider: text("ai_provider", {
      enum: ["openrouter", "gemini", "codex"],
    }),
    aiProviderV2: text("ai_provider_v2", {
      enum: ["openrouter", "gemini", "codex"],
    }),
    openrouterModel: text("openrouter_model"),
    usageJson: text("usage_json"),
    resultJson: text("result_json"),
    errorMessage: text("error_message"),
    renderStatus: text("render_status", {
      enum: ["queued", "rendering", "uploading", "completed", "failed"],
    }),
    renderResultJson: text("render_result_json"),
    renderErrorMessage: text("render_error_message"),
    renderUpdatedAt: integer("render_updated_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("analysis_jobs_owner_idx").on(table.ownerId),
    index("analysis_jobs_source_idx").on(table.sourceId),
  ],
);

export const sourceTranscripts = sqliteTable("source_transcripts", {
  sourceId: text("source_id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  objectKey: text("object_key").notNull(),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const channelWatchlist = sqliteTable(
  "channel_watchlist",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    channelId: text("channel_id").notNull(),
    channelTitle: text("channel_title").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastSeenVideoId: text("last_seen_video_id"),
    lastCheckedAt: integer("last_checked_at"),
    lastError: text("last_error"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("channel_watchlist_owner_idx").on(table.ownerId),
    uniqueIndex("channel_watchlist_owner_channel_unique").on(
      table.ownerId,
      table.channelId,
    ),
  ],
);

export const downloadJobs = sqliteTable(
  "download_jobs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    sourceId: text("source_id").notNull(),
    sourceUrl: text("source_url").notNull(),
    status: text("status", {
      enum: ["queued", "downloading", "uploading", "completed", "failed"],
    }).notNull(),
    progressPercent: integer("progress_percent").notNull(),
    mediaObjectKey: text("media_object_key"),
    mediaFilename: text("media_filename"),
    mediaContentType: text("media_content_type"),
    mediaSizeBytes: integer("media_size_bytes"),
    captionsObjectKey: text("captions_object_key"),
    captionsFilename: text("captions_filename"),
    errorMessage: text("error_message"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("download_jobs_owner_idx").on(table.ownerId),
    index("download_jobs_source_idx").on(table.sourceId),
    index("download_jobs_status_idx").on(table.status),
  ],
);
