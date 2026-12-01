CREATE TABLE `tool_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`principal_kind` text NOT NULL,
	`principal_id` text DEFAULT '' NOT NULL,
	`surface` text NOT NULL,
	`tool` text NOT NULL,
	`input_hash` text NOT NULL,
	`summary` text NOT NULL,
	`preview` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`result` text
);
--> statement-breakpoint
CREATE INDEX `tool_approvals_expiry_idx` ON `tool_approvals` (`expires_at`);--> statement-breakpoint
CREATE INDEX `tool_approvals_principal_idx` ON `tool_approvals` (`principal_kind`,`principal_id`);--> statement-breakpoint
CREATE TABLE `tool_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`principal_kind` text NOT NULL,
	`principal_id` text DEFAULT '' NOT NULL,
	`surface` text NOT NULL,
	`tool` text NOT NULL,
	`input_digest` text NOT NULL,
	`status` text NOT NULL,
	`error_code` text,
	`request_id` text NOT NULL,
	`approval_id` text,
	`duration_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tool_audit_created_at_idx` ON `tool_audit` (`created_at`);--> statement-breakpoint
CREATE INDEX `tool_audit_tool_idx` ON `tool_audit` (`tool`);--> statement-breakpoint
CREATE INDEX `tool_audit_request_idx` ON `tool_audit` (`request_id`);--> statement-breakpoint
CREATE TABLE `tool_idempotency` (
	`id` text PRIMARY KEY NOT NULL,
	`principal_kind` text NOT NULL,
	`principal_id` text DEFAULT '' NOT NULL,
	`tool` text NOT NULL,
	`client_request_id` text NOT NULL,
	`result` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tool_idempotency_key_unique` ON `tool_idempotency` (`principal_kind`,`principal_id`,`tool`,`client_request_id`);--> statement-breakpoint
CREATE INDEX `tool_idempotency_expiry_idx` ON `tool_idempotency` (`expires_at`);--> statement-breakpoint
ALTER TABLE `personal_access_tokens` ADD `scopes` text DEFAULT '["content.read"]' NOT NULL;