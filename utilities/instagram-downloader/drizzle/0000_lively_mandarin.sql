CREATE TABLE `instagram_state` (
	`key` text PRIMARY KEY NOT NULL,
	`json_value` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `instagram_state_expires` ON `instagram_state` (`expires_at`);