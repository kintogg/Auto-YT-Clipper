import { ensureDatabase, getD1 } from "./db";
import { ApiError } from "./http";

export type PermissionBasis = "owned" | "licensed" | "explicit_permission";
export type SourceType =
  | "reference_url"
  | "direct_media_url"
  | "uploaded_media";

export type SourceRecord = {
  id: string;
  owner_id: string;
  source_type: SourceType;
  source_url: string | null;
  title: string;
  permission_basis: PermissionBasis;
  permission_note: string;
  media_object_key: string | null;
  media_filename: string | null;
  media_content_type: string | null;
  media_size_bytes: number | null;
  permission_recorded_at: number;
  created_at: number;
  updated_at: number;
};

export function personalSourceRecord(): {
  basis: PermissionBasis;
  note: string;
} {
  return {
    basis: "owned",
    note: "Private personal-use source.",
  };
}

export function validateSourceUrl(value: unknown): string {
  let url: URL;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    throw new ApiError(400, "Enter a valid http or https source URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ApiError(400, "Only http and https source URLs are supported.");
  }
  if (
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "::1"
  ) {
    throw new ApiError(400, "Local network URLs cannot be registered.");
  }
  return url.toString();
}

export async function getSource(
  ownerId: string,
  sourceId: string,
): Promise<SourceRecord> {
  await ensureDatabase();
  const source = await getD1()
    .prepare("SELECT * FROM sources WHERE id = ? AND owner_id = ? LIMIT 1")
    .bind(sourceId, ownerId)
    .first<SourceRecord>();
  if (!source) throw new ApiError(404, "Source not found.");
  return source;
}

export function publicSource(source: SourceRecord) {
  return {
    id: source.id,
    type: source.source_type,
    url: source.source_url,
    title: source.title,
    media:
      source.media_object_key
        ? {
            filename: source.media_filename,
            contentType: source.media_content_type,
            sizeBytes: source.media_size_bytes,
          }
        : null,
    createdAt: source.created_at,
  };
}
