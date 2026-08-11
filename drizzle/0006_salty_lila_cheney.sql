ALTER TABLE `sources` ADD `dedupe_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `sources_owner_dedupe_unique` ON `sources` (`owner_id`,`dedupe_key`);