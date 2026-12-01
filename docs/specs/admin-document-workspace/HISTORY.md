# 管理端共享文档工作区 主题历史

> 这里记录主题局部生命周期、替换、兼容性与必要背景；完整 ADR 取舍保留在 `docs/adr/`。规范正文仍以 `./SPEC.md` 为准。

## Lifecycle / Compatibility

- 新增主题，接管文章编辑页与 Playbook 工作区共用的编辑载体、标签、脏状态与保存逻辑。
- [Admin Soft UI redesign](../admin-soft-ui-redesign/SPEC.md) 继续拥有后台视觉系统，其验收 #13/#18 保持为行为约束；本主题不改变这些行为。
- [Style Playbook 源库读写与双向同步](../style-playbook-authoring/SPEC.md) 的 `REQ-PBA-019` 继续拥有对象树、面板内容、公开预览与发布批次语义；本主题接管其编辑壳与标签/保存逻辑。
- 两条路由、导航入口与 `/api/admin/*` 契约保持独立，不因共享组件而合并。

## Replacements / Background

- 起点是 `/admin/playbook` 以独立卡片页实现，与文章编辑页分别声明页头、编辑面、保存入口和状态反馈。Playbook 缺少标签、未保存保护与 URL 同步，编辑面退化为裸文本域，页面结构也不再符合 `DESIGN.md` 的“先结构、后卡片”。
- 共享层以文档适配器隔离领域数据：共享的是页头操作、标签、文档条、保存流水线与编辑器；数据查询、路由参数、公开投影与领域面板仍留在各自主题。
- 文章编辑页作为第一个适配器，行为保持不变；Playbook 作为第二个适配器接入，并补上标签、脏状态、深链、确认与中文文案。
- app shell 原以硬编码路径判断全高工作区，本主题改为通用工作区路由机制。
- 落地结果：共享层位于 `apps/admin/src/workspace/`；文章编辑与 Playbook 使用同一工作区壳、标签状态机、保存准备流水线与 `UniversalEditor`。Playbook 编辑器仅提供 Source 与对照，附件写入对象资源；对象树进入 route sidebar，发布、预览、对象元数据与历史作为领域面板。
- Playbook 的对象树同时承载“激活标签”和“批次勾选”两种选择状态；界面用文案区分，避免把浏览误认为发布选择。

## Related Changes

- None

## References

- `./SPEC.md`
- `./IMPLEMENTATION.md`
- [ADR 0052](../../adr/0052-shared-admin-document-workspace.md)
- [Admin Soft UI redesign](../admin-soft-ui-redesign/SPEC.md)
- [Style Playbook 源库读写与双向同步](../style-playbook-authoring/SPEC.md)
- [GLOSSARY.md](../../../GLOSSARY.md)
