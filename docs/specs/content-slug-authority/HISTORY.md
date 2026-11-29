# 内容 slug 的数据库权威与唯一性 主题历史

> 记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。

## Lifecycle / Compatibility

- 新增主题。`content-git-sync` 继续拥有内容仓库布局与双向同步；本主题新增 slug 的身份与唯一性契约，不改变仓库文件名。

## Replacements / Background

- 偏差来源：2025-09 的 `generateSlugFromPath` 对 8 位字母数字文件名尾部直接返回新生成的随机标识，每扫描一次产生一个新值；2026-06 改为保留该标识，但库内历史值已无法从文件名复现。
- 第二个偏差来源：`src/lib/url-utils.ts` 另有一套早于统一规范化的实现，不剥离日期前缀、只映射少量汉字，并且忽略 Memo 的标题尾部，导致同一路径在两个入口得到不同 URL。
- 重复 slug 来自同一标题在不同日期创建的 Memo：`memos.create` 只对内容 id 做后缀消解，slug 仍由文件名推导，因此同标题必然同 slug。
- 线上影响：按 slug 读取以 `limit 1` 且无排序返回第一行，被遮蔽行永久不可达；公开列表出现重复条目，sitemap 出现重复 URL。

## Related Changes

- Refs: #549（本主题的发现入口）、#547（删除时间戳启发式分支，与本偏差独立）。

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
