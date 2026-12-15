CREATE TABLE `content_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`domain` text NOT NULL,
	`content_key` text NOT NULL,
	`revision` integer NOT NULL,
	`slug` text NOT NULL,
	`change_kind` text NOT NULL,
	`batch_id` text,
	`created_at` integer NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_id` text,
	`surface` text NOT NULL,
	`tool` text,
	`request_id` text,
	`approval_id` text,
	`reason` text,
	`content_hash` text NOT NULL,
	`payload_version` integer DEFAULT 1 NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `content_revisions_identity_revision` ON `content_revisions` (`domain`,`content_key`,`revision`);--> statement-breakpoint
CREATE INDEX `content_revisions_created` ON `content_revisions` (`created_at`);--> statement-breakpoint
CREATE INDEX `content_revisions_content_created` ON `content_revisions` (`content_key`,`created_at`);--> statement-breakpoint
CREATE INDEX `content_revisions_slug_created` ON `content_revisions` (`slug`,`created_at`);--> statement-breakpoint
CREATE INDEX `content_revisions_actor_created` ON `content_revisions` (`actor_kind`,`actor_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `content_revision_files` (
	`revision_id` text NOT NULL,
	`sha256` text NOT NULL,
	PRIMARY KEY(`revision_id`, `sha256`)
);
--> statement-breakpoint
CREATE INDEX `content_revision_files_sha` ON `content_revision_files` (`sha256`);
