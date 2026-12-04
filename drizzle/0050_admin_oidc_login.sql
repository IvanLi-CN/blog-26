CREATE TABLE `admin_oidc_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`state_hash` text NOT NULL,
	`nonce` text NOT NULL,
	`code_verifier` text NOT NULL,
	`return_to` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`consumed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admin_oidc_attempts_state_unique` ON `admin_oidc_attempts` (`state_hash`);--> statement-breakpoint
CREATE INDEX `admin_oidc_attempts_expiry_idx` ON `admin_oidc_attempts` (`expires_at`);--> statement-breakpoint
CREATE TABLE `admin_oidc_events` (
	`id` text PRIMARY KEY NOT NULL,
	`admin_user_id` text,
	`issuer` text,
	`subject` text,
	`action` text NOT NULL,
	`result` text NOT NULL,
	`error_code` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`admin_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `admin_oidc_events_admin_time_idx` ON `admin_oidc_events` (`admin_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `admin_oidc_events_time_idx` ON `admin_oidc_events` (`created_at`);--> statement-breakpoint
CREATE TABLE `admin_oidc_identities` (
	`id` text PRIMARY KEY NOT NULL,
	`admin_user_id` text NOT NULL,
	`issuer` text NOT NULL,
	`subject` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`admin_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admin_oidc_identities_admin_unique` ON `admin_oidc_identities` (`admin_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `admin_oidc_identities_issuer_subject_unique` ON `admin_oidc_identities` (`issuer`,`subject`);