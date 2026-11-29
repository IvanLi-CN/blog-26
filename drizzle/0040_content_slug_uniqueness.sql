-- Content slug becomes a database-owned unique identity (ADR 0046).
-- Order matters: repair rows first, then create the unique index. Creating it first would
-- abort on the three known duplicate groups, and every create that reuses a title would 500.

-- 1. Retire the older duplicate of a migrated Memo. `Memos/20250328_MCU_IO_口保护方法.md` and
-- `Memos/mcuio-kou3-bao3-hu4-fang1-fa3.md` are the same memo written twice: identical title and
-- body, the newer file also carries the inline image. Keep the newer one and its slug, retire the
-- older row and every projection that points at it.
DELETE FROM `post_embeddings` WHERE `post_id` = 'Memos/20250328_MCU_IO_口保护方法.md';
--> statement-breakpoint
DELETE FROM `content_repo_baselines` WHERE `content_id` = 'Memos/20250328_MCU_IO_口保护方法.md';
--> statement-breakpoint
UPDATE `memo_clippings` SET `deleted` = 1,
  `updated_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE `memo_id` = 'Memos/20250328_MCU_IO_口保护方法.md';
--> statement-breakpoint
DELETE FROM `posts` WHERE `id` = 'Memos/20250328_MCU_IO_口保护方法.md';
--> statement-breakpoint
-- 2. Rename every remaining shadowed row. The row a slug lookup currently serves is the lowest
-- rowid (that is what `limit 1` without `ORDER BY` returned), so it keeps its slug and its URL.
-- Shadowed rows get their own publication date as a prefix, which makes each value traceable and
-- keeps values that already exist in the table untouched.
UPDATE `posts`
SET `slug` = substr(
    '00000000' || COALESCE(strftime('%Y%m%d', `publish_date` / 1000, 'unixepoch'), '19700101'),
    -8
  ) || '-' || `slug`
WHERE EXISTS (
  SELECT 1 FROM `posts` AS `keeper`
  WHERE `keeper`.`type` = `posts`.`type`
    AND lower(`keeper`.`slug`) = lower(`posts`.`slug`)
    AND `keeper`.`rowid` < `posts`.`rowid`
);
--> statement-breakpoint
-- A date prefix can still collide when two shadowed rows share a date and slug. Rowid is unique,
-- so this second pass always terminates, and it only touches rows that remain shadowed.
UPDATE `posts`
SET `slug` = `slug` || '-' || `rowid`
WHERE EXISTS (
  SELECT 1 FROM `posts` AS `keeper`
  WHERE `keeper`.`type` = `posts`.`type`
    AND lower(`keeper`.`slug`) = lower(`posts`.`slug`)
    AND `keeper`.`rowid` < `posts`.`rowid`
);
--> statement-breakpoint
-- 3. The unique index compares bytes. Normalise case before it exists, so `Memo-A` and `memo-a`
-- cannot become two rows behind the index's back.
UPDATE `posts` SET `slug` = lower(`slug`) WHERE `slug` != lower(`slug`);
--> statement-breakpoint
-- 4. Vector rows carry a denormalised slug. Point them at the identity they belong to, or semantic
-- search keeps joining on a slug no row owns.
UPDATE `post_embeddings`
SET `slug` = (SELECT `posts`.`slug` FROM `posts` WHERE `posts`.`id` = `post_embeddings`.`post_id`)
WHERE EXISTS (
  SELECT 1 FROM `posts`
  WHERE `posts`.`id` = `post_embeddings`.`post_id`
    AND `posts`.`slug` != `post_embeddings`.`slug`
);
--> statement-breakpoint
UPDATE `post_embeddings` SET `slug` = lower(`slug`) WHERE `slug` != lower(`slug`);
--> statement-breakpoint
-- 5. Enforce the invariant.
CREATE UNIQUE INDEX `posts_type_slug_unique` ON `posts` (`type`, `slug`);
