CREATE TABLE `channel_watchlist` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`channel_title` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_seen_video_id` text,
	`last_checked_at` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `channel_watchlist_owner_idx` ON `channel_watchlist` (`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_watchlist_owner_channel_unique` ON `channel_watchlist` (`owner_id`,`channel_id`);