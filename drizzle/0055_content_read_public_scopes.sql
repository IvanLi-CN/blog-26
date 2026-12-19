PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_personal_access_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`label` text,
	`token_hash` text NOT NULL,
	`scopes` text DEFAULT '["content.read_public"]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`revoked_at` integer,
	`last_used_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_personal_access_tokens`("id", "user_id", "label", "token_hash", "scopes", "created_at", "updated_at", "revoked_at", "last_used_at") SELECT "id", "user_id", "label", "token_hash", "scopes", "created_at", "updated_at", "revoked_at", "last_used_at" FROM `personal_access_tokens`;--> statement-breakpoint
DROP TABLE `personal_access_tokens`;--> statement-breakpoint
ALTER TABLE `__new_personal_access_tokens` RENAME TO `personal_access_tokens`;--> statement-breakpoint
UPDATE `personal_access_tokens`
SET `scopes` = REPLACE(`scopes`, '"content.read"', '"content.read_public"')
WHERE `scopes` LIKE '%"content.read"%';--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `pat_token_unique` ON `personal_access_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `pat_user_idx` ON `personal_access_tokens` (`user_id`);--> statement-breakpoint
CREATE INDEX `pat_revoked_idx` ON `personal_access_tokens` (`revoked_at`);