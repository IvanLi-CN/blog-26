CREATE TABLE `admin_oidc_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`config` text NOT NULL,
	`revision` integer NOT NULL,
	`updated_at` integer NOT NULL
);
