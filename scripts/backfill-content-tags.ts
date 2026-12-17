#!/usr/bin/env bun
/**
 * 把内容标签重建进数据库。
 *
 * 标签的来源是「正文内联 ∪ 显式标签」，写入时解析落库（ADR 0060）。此脚本对存量行
 * 重跑同一规则，让解析器升级后能由数据层整体回收，而不是永久钉在库里：
 * - 补写：正文解析得到、但 `posts.tags` 里没有的值（此前只在读取时临时叠加）；
 * - 剔除：形状不是合法标签路径的值（夹带标点的解析残片）、纯数字、十六进制色值、
 *   只在 URL hash 片段或围栏代码块里出现的旧解析产物；
 * - 保留：正文完全没有提到的值，视为人工指派；文章存值不按正文判定，正文里的 `#` 不是证据；
 * - 同义合并（`Open-Source`→`OpenSource`、`tools/CLI`→`Tools/CLI`），正文里的 `#标签` 一并改写。
 *
 * 闪念的正文证据取作者原稿：剪藏行的 `posts.body` 是阅读投影，原稿在 `metadata.content`，
 * 合并与改写都落回 `metadata.content`，投影保持不动。
 * 之后清空已无内容引用的分组引用，保留 `tags` 元数据行及其图标。
 * 内容行以数据库为权威（CONTENT_AUTHORITY=database）；Markdown 投影在下次重建时由数据库重新生成。
 * 脚本幂等：重复执行不产生新改动，解析器变更后重跑即可。
 *
 * 计划任务 `tags-backfill` 复用同一实现：定时触发只巡检，手动触发才写入。
 *
 * 用法：默认 dry-run，只报告将要发生的改动。
 *   DB_PATH=/app/data/sqlite.db bun scripts/backfill-content-tags.ts
 *   DB_PATH=/app/data/sqlite.db bun scripts/backfill-content-tags.ts --apply
 */
import path from "node:path";
import { runTagBackfill } from "../src/lib/tag-backfill/apply";

function main() {
  const result = runTagBackfill({
    dbPath: path.resolve(process.cwd(), process.env.DB_PATH || "./sqlite.db"),
    backupDir: path.resolve(process.cwd(), "dev-data"),
    mode: process.argv.slice(2).includes("--apply") ? "apply" : "dry-run",
  });

  console.log(`DB_PATH=${result.dbPath}`);
  console.log(`mode=${result.mode}`);
  // 读侧还会剔除素材不可用的内容，所以这里是候选规模，不是部署后的真实计数。
  console.log(`content_tags_candidate=${result.candidateTags}`);
  console.log(`changed_rows=${result.changedRows}`);
  console.log(`filled_values=${result.filled}`);
  console.log(`dropped_values=${result.dropped}`);
  console.log(`renamed_values=${result.renamed}`);
  console.log(`body_rewrites=${result.bodyRewrites}`);
  console.log(`orphan_group_rows=${result.orphanGroups}`);
  for (const item of result.drops) {
    console.log(`  drop ${JSON.stringify(item.tag)} (${item.reason}) ${item.type}:${item.slug}`);
  }
  for (const item of result.fills) {
    console.log(`  fill ${JSON.stringify(item.tag)} ${item.type}:${item.slug}`);
  }
  for (const item of result.rewrites) {
    console.log(`  body ${item.type}:${item.slug}`);
  }
  for (const item of result.renames) {
    console.log(`  rename ${JSON.stringify(item.from)} -> ${JSON.stringify(item.to)}`);
  }
  for (const group of result.ungroups) {
    console.log(`  ungroup ${JSON.stringify(group)}`);
  }
  for (const pair of result.migrations) {
    console.log(
      `  migrate ${JSON.stringify(pair.from)} -> ${JSON.stringify(pair.to)}${pair.deleted ? "" : " (keep row)"}`
    );
  }
  if (result.mode === "dry-run") {
    console.log("result=no-write");
    return;
  }
  if (result.backupPath) console.log(`backup=${result.backupPath}`);
  console.log(`applied_rows=${result.appliedRows}`);
  // 没有备份就等于没有写入：runbook 用 backup= 判断这一轮是否真的落了变更。
  console.log(result.backupPath ? "result=applied" : "result=no-write");
}

// 直接执行时才连接数据库；测试与任务导入本模块只使用纯规划函数。
if (import.meta.main) main();
