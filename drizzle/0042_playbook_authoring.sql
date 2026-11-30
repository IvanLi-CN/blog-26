CREATE TABLE `playbook_action_audits` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text,
	`actor` text NOT NULL,
	`source` text NOT NULL,
	`action` text NOT NULL,
	`kind` text,
	`slug` text,
	`result` text NOT NULL,
	`base_hash` text,
	`commit` text,
	`error_code` text,
	`error` text,
	`started_at` integer NOT NULL,
	`finished_at` integer NOT NULL,
	`duration_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `playbook_action_audits_batch` ON `playbook_action_audits` (`batch_id`);--> statement-breakpoint
CREATE INDEX `playbook_action_audits_object` ON `playbook_action_audits` (`kind`,`slug`);--> statement-breakpoint
CREATE INDEX `playbook_action_audits_started` ON `playbook_action_audits` (`started_at`);--> statement-breakpoint
CREATE TABLE `playbook_drafts` (
	`key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`slug` text NOT NULL,
	`operation` text NOT NULL,
	`target_slug` text,
	`base_hash` text,
	`base_commit` text,
	`status` text NOT NULL,
	`files` text NOT NULL,
	`pushed_hash` text,
	`actor` text NOT NULL,
	`source` text NOT NULL,
	`commit` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `playbook_drafts_status` ON `playbook_drafts` (`status`);--> statement-breakpoint
CREATE INDEX `playbook_drafts_target` ON `playbook_drafts` (`kind`,`target_slug`);--> statement-breakpoint
CREATE TABLE `playbook_publish_batch_items` (
	`batch_id` text NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`slug` text NOT NULL,
	`action` text NOT NULL,
	`status` text NOT NULL,
	`base_hash` text,
	`base_commit` text,
	`commit` text,
	`hash` text,
	`error_code` text,
	`error` text,
	`path` text,
	`started_at` integer NOT NULL,
	`finished_at` integer NOT NULL,
	PRIMARY KEY(`batch_id`, `key`),
	FOREIGN KEY (`batch_id`) REFERENCES `playbook_publish_batches`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `playbook_publish_batch_items_object` ON `playbook_publish_batch_items` (`kind`,`slug`);--> statement-breakpoint
CREATE TABLE `playbook_publish_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`actor` text NOT NULL,
	`source` text NOT NULL,
	`status` text NOT NULL,
	`commit` text,
	`error_code` text,
	`error` text,
	`created_at` integer NOT NULL,
	`completed_at` integer,
	`duration_ms` integer
);
--> statement-breakpoint
CREATE INDEX `playbook_publish_batches_created` ON `playbook_publish_batches` (`created_at`);
