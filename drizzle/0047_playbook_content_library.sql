CREATE TABLE `playbook_content_objects` (
	`key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`slug` text NOT NULL,
	`path` text NOT NULL,
	`content_hash` text NOT NULL,
	`revision` integer NOT NULL,
	`payload` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `playbook_content_objects_kind_slug` ON `playbook_content_objects` (`kind`,`slug`);--> statement-breakpoint
CREATE INDEX `playbook_content_objects_path` ON `playbook_content_objects` (`path`);--> statement-breakpoint
CREATE TABLE `playbook_content_revisions` (
	`revision` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`batch_id` text,
	`actor` text NOT NULL,
	`source` text NOT NULL,
	`snapshot_fingerprint` text NOT NULL,
	`public_projection_hash` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `playbook_content_revisions_created` ON `playbook_content_revisions` (`created_at`);--> statement-breakpoint
CREATE TABLE `playbook_sync_baselines` (
	`object_key` text PRIMARY KEY NOT NULL,
	`files` text NOT NULL,
	`remote_commit` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `playbook_drafts` ADD `base_revision` integer;--> statement-breakpoint
ALTER TABLE `playbook_publish_batches` ADD `revision` integer;--> statement-breakpoint
ALTER TABLE `playbook_snapshots` ADD `revision` integer DEFAULT 0 NOT NULL;