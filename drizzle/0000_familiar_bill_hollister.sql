CREATE TABLE `analysis_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`source_id` text NOT NULL,
	`status` text NOT NULL,
	`transcript_source` text,
	`transcript_object_key` text,
	`ai_provider` text,
	`openrouter_model` text,
	`result_json` text,
	`error_message` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `analysis_jobs_owner_idx` ON `analysis_jobs` (`owner_id`);--> statement-breakpoint
CREATE INDEX `analysis_jobs_source_idx` ON `analysis_jobs` (`source_id`);--> statement-breakpoint
CREATE TABLE `app_settings` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`ai_provider` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sources` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`source_type` text NOT NULL,
	`source_url` text,
	`title` text NOT NULL,
	`permission_basis` text NOT NULL,
	`permission_note` text NOT NULL,
	`media_object_key` text,
	`media_filename` text,
	`media_content_type` text,
	`media_size_bytes` integer,
	`permission_recorded_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sources_owner_idx` ON `sources` (`owner_id`);