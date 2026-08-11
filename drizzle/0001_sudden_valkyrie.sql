CREATE TABLE `download_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`source_id` text NOT NULL,
	`source_url` text NOT NULL,
	`status` text NOT NULL,
	`progress_percent` integer NOT NULL,
	`media_object_key` text,
	`media_filename` text,
	`media_content_type` text,
	`media_size_bytes` integer,
	`captions_object_key` text,
	`captions_filename` text,
	`error_message` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `download_jobs_owner_idx` ON `download_jobs` (`owner_id`);--> statement-breakpoint
CREATE INDEX `download_jobs_source_idx` ON `download_jobs` (`source_id`);--> statement-breakpoint
CREATE INDEX `download_jobs_status_idx` ON `download_jobs` (`status`);--> statement-breakpoint
CREATE TABLE `source_transcripts` (
	`source_id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`object_key` text NOT NULL,
	`filename` text NOT NULL,
	`content_type` text NOT NULL,
	`created_at` integer NOT NULL
);
