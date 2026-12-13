CREATE TABLE `content_files` (
	`sha256` text PRIMARY KEY NOT NULL,
	`hash_algo` text DEFAULT 'sha256' NOT NULL,
	`bytes` integer NOT NULL,
	`mime` text,
	`storage_key` text NOT NULL,
	`storage_class` text DEFAULT 'blob' NOT NULL,
	`retention_class` text DEFAULT 'content' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `content_file_refs` (
	`content_kind` text NOT NULL,
	`content_id` text NOT NULL,
	`role` text NOT NULL,
	`path` text NOT NULL,
	`sha256` text,
	`original_name` text,
	`mime` text,
	`indexed_at` integer NOT NULL,
	PRIMARY KEY(`content_kind`, `content_id`, `role`, `path`),
	FOREIGN KEY (`sha256`) REFERENCES `content_files`(`sha256`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `content_file_refs_sha` ON `content_file_refs` (`sha256`);--> statement-breakpoint
CREATE INDEX `content_file_refs_path` ON `content_file_refs` (`path`);--> statement-breakpoint
CREATE INDEX `content_file_refs_content` ON `content_file_refs` (`content_kind`,`content_id`);
