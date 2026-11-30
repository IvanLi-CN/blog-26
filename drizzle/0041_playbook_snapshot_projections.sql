-- Persist the full adopted Playbook version: source snapshot identity and bodies,
-- the administrator projection, and the public projection digest. Legacy rows keep
-- readable public `catalog`/`search` columns and fall back to null for these fields.
ALTER TABLE `playbook_snapshots` ADD `source_snapshot` text;
--> statement-breakpoint
ALTER TABLE `playbook_snapshots` ADD `source_identity` text;
--> statement-breakpoint
ALTER TABLE `playbook_snapshots` ADD `public_projection_hash` text;
--> statement-breakpoint
ALTER TABLE `playbook_snapshots` ADD `admin_catalog` text;
--> statement-breakpoint
ALTER TABLE `playbook_snapshots` ADD `admin_search` text;
