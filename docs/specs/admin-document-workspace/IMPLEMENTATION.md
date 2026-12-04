# 管理端共享文档工作区 实现状态

> 当前有效规范以 `./SPEC.md` 为准；这里记录实现覆盖、交付进度与 rollout 事实。

## Current Status

- Implementation: in progress（共享工作区、Playbook WYSIWYG 子集、frontmatter/正文分离与顶层块拼接已落地；剩余 baseRevision 迁移、admin Playwright 回归与视觉证据）
- Lifecycle: active
- Catalog note: 共享工作区已接入文章编辑与 Playbook；Playbook 使用标签、编辑视图、route sidebar 对象树与按需领域对话框。

## Implementation Coverage

- `REQ-ADW-001`：`apps/admin/src/workspace/document-workspace.tsx` 提供页头操作、标签条、文档条、模式槽、脏徽章、关闭确认与固定全高工作区；`/admin/posts/editor` 与 `/admin/playbook` 均由其渲染。
- `REQ-ADW-002`：`apps/admin/src/workspace/document-types.ts` 定义 `WorkspaceAdapter`（load / save / documentSearch / 可选 remove、uploadAsset）；共享层不导入任何文章或 Playbook 的 API、查询键或领域类型。Playbook 保存当前仍用 `baseHash`/`baseCommit`；`baseRevision` 按 ADR 0053 待迁移。
- `REQ-ADW-003`：`apps/admin/src/workspace/use-document-session.ts` 提供标签激活、关闭守卫与激活回退；Playbook 对象树按标签打开，切换标签保留未保存内容。
- `REQ-ADW-004`：`apps/admin/src/workspace/document-save.ts` 统一解析、frontmatter 规范化、诊断阻断与写入准备；保存期间编辑面通过 `inert` 只读，文章保留既有 `tags` 修正，Playbook 关闭自动修正。
- `REQ-ADW-005`：两个编辑面使用同一 `UniversalEditor`；文章保留 WYSIWYG / Source / 对照，Playbook 默认 WYSIWYG，保留 Source 与对照；子集外文档强制 Source 并展示原因；frontmatter/正文分离与顶层块拼接已落地；`uploadAsset` 由适配器注入，Playbook 写入对象资源。
- `REQ-ADW-006`：`apps/admin/src/workspace/use-document-url.ts` 负责 URL 同步；文章继续使用 `slug`/`id`，Playbook 使用 `key=<kind>:<slug>`，两页在初始恢复完成后才改写 URL；首帧存在 `?slug=`/`?key=` 时不会在文档恢复前清除深链。
- `REQ-ADW-007`：`apps/admin/src/components/app-shell.tsx` 改用 `useAppShellWorkspaceLayout` 注册全高布局，不再硬编码 `/posts/editor`；Playbook 对象树注册为 route sidebar；领域面板经页头下拉打开的对话框渲染，`aside` 插槽保留未用。
- `REQ-ADW-008`：Playbook 发布与移动使用确认对话框；批次/对象状态、审计动作与来源显示中文标签；导航与页头统一为 `Style Playbook`。
- `REQ-ADW-009`：文章编辑的多标签、模式、纯文本限制、数据库文章边界重组与 `?slug`/`?id` 入口保持；Playbook 的编辑视图、预览、批次与状态语义保持；既有 `/api/admin/*` 字段兼容，新增 `pull` 与 `rollback` 为增量。
- Web Demo 场景：`apps/admin/src/demo/mock-playbook-api.ts` 提供 Topic、项目实践与 Policy 共二十一个预设对象（含公开与私有 Policy）、草稿、资源、预览与发布批次；管理端 Demo 导航重新包含 `Style Playbook`，构建后可在 `/admin/playbook` 直接操作标签、保存、预览与批次。

## Verification

- `bun run check`（biome + admin UI boundary + semantic tokens）通过。
- `bun test --isolate apps/admin/src` 通过（92 tests）。
- `bun run admin:build:compiled` 通过。
- 新增聚焦测试：`apps/admin/src/workspace/document-save.test.ts`、`apps/admin/src/workspace/use-document-session.test.tsx`；`apps/admin/src/pages/playbook.test.tsx` 已按新工作区更新。
- `bun run web-demo:build` 通过；在 `WEB_DEMO_PORT=61663` 启动后用 Orca 内置浏览器验证 `/admin/playbook` 预设对象、标签打开与 Source/对照，以及 `/admin/posts/editor` 共享壳。

## Rollout Facts

- 共享层位于 `apps/admin/src/workspace/`；Playbook 不再维护本地 YAML 解析。
- Playbook 的对象树只负责文件浏览与标签激活；发布批次勾选位于发布对话框。
- 管理端编辑器 Playwright 用例与 Web Demo 视觉证据尚未在本次环境运行：本机 `25090/25093/25094` 端口由另一 worktree（`coffinfish`）的 Web Demo/Astro/Vite 进程占用，未接管。

## Remaining Gaps

- 运行既有 admin 编辑器 Playwright 回归；桌面与移动端截图证据尚未归档。

## Related Changes

- None
