# 内容 slug 的数据库权威与唯一性 主题历史

> 记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。

## Lifecycle / Compatibility

- 新增主题。`content-git-sync` 继续拥有内容仓库布局与双向同步；本主题新增 slug 的身份与唯一性契约，不改变仓库文件名。

## Replacements / Background

- 偏差来源：2025-09 的 `generateSlugFromPath` 对 8 位字母数字文件名尾部直接返回新生成的随机标识，每扫描一次产生一个新值；2026-06 改为保留该标识，但库内历史值已无法从文件名复现。
- 第二个偏差来源：`src/lib/url-utils.ts` 另有一套早于统一规范化的实现，不剥离日期前缀、只映射少量汉字，并且忽略 Memo 的标题尾部，导致同一路径在两个入口得到不同 URL。
- 重复 slug 来自同一标题在不同日期创建的 Memo：`memos.create` 只对内容 id 做后缀消解，slug 仍由文件名推导，因此同标题必然同 slug。
- 线上影响：按 slug 读取以 `limit 1` 且无排序返回第一行，被遮蔽行永久不可达；公开列表出现重复条目，sitemap 出现重复 URL。

## 三组重复与处置（0040）

三组都是同类型不同内容，但成因不同，处置也不同。

| slug | 被服务行（最小 rowid） | 被遮蔽行 | 处置 |
| --- | --- | --- | --- |
| `install` | `20231106_install.md`（cloc 用法） | `20240114_install.md`（Rust 工具链） | 保留被服务行，另一行改名 `20240114-install` |
| `huo4-qu3-…` | `20231105_…子目录.md`（自动重试 pull） | `20231016_…子目录.md`（批量更新 compose） | 保留被服务行，另一行改名 `20231016-…` |
| `mcuio-kou3-…` | `20250328_MCU_IO…md`（无图） | `mcuio-….md`（同文 + 4 张内联图） | 判为同一篇的两次写入，删除旧行，slug 让给新行 |

前两组是两篇独立内容，只能改名，不能合并。第三组的正文逐句相同，新行只是补入了 4 张截图（`inline-1758509260{101,491,632,782}.png`，存于 `Memos/assets/`，是真实 PNG 文件而非 base64），因此属于同一篇 memo 的后续修订。

处置依据来自线上不一致，而不是偏好：同一 URL 在两个 origin 上命中不同行。

| origin | 解析方式 | 命中行 | 日期 | 图片 |
| --- | --- | --- | --- | --- |
| `ivanli.cc`（静态快照） | `snapshot.memos.find(slug)`，列表按 `publishDate DESC` | `mcuio-….md` | 2025-09-22 | 4 |
| `console.ivanli.cc` / `api.ivanli.cc` | `memos.bySlug` 的 `limit 1`，无 `ORDER BY` | `20250328_MCU_IO….md` | 2025-03-28 | 0 |

保留无图行会让公开站也退化到无图版本；保留新行则让 Console 与 API 回到与公开站一致。因此选择删除旧行。旧行没有剪藏、评论或表态引用，只有一条向量与一条同步基线需要一并删除。

## Related Changes

- Refs: #549（本主题的发现入口）、#547（删除时间戳启发式分支，与本偏差独立）。
- 0040 的数据修复语义由 `src/lib/content-slug-migration.test.ts` 固定：fixture 复刻三组重复与生产 rowid 顺序，直接执行迁移文件。

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
