CREATE TABLE `data_migrations` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`applied_at` integer NOT NULL,
	`detail` text
);
