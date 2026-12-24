export const TOOL_COMMAND_LABELS: Record<string, { label: string; description: string }> = {
  "ai.ask": {
    label: "询问站点",
    description: "用站内检索和可选联网搜索回答问题，并给出编号引用。",
  },
  "ai.rewrite": {
    label: "改写文本",
    description: "按明确指令改写输入，不添加新事实。",
  },
  "ai.summarize": {
    label: "摘要文本",
    description: "将输入压缩为一次有界摘要。",
  },
  "ai.tag_suggest": {
    label: "推荐标签",
    description: "基于内容推荐一组标签，优先使用站内已有标签。",
  },
  "ai.translate": {
    label: "翻译文本",
    description: "将输入翻译为目标语言，单轮返回。",
  },
  "comment.archive": {
    label: "归档评论",
    description: "软删除评论并保留回复和记录；恢复在后台完成。",
  },
  "comment.create": {
    label: "创建评论",
    description: "以当前身份发表评论；读者评论待审核，管理员评论遵循既有规则。",
  },
  "comment.list": {
    label: "评论列表",
    description: "查看内容目标的评论；读者只看已通过评论和自己的待审评论。",
  },
  "comment.moderate": {
    label: "审核评论",
    description: "设置评论审核状态；管理员评论只能保持已通过。",
  },
  "comment.update": {
    label: "编辑评论",
    description: "修改评论正文，仅管理员可用。",
  },
  "config.assistant_quota.get": {
    label: "读取助手配额",
    description: "读取全局助手配额策略。",
  },
  "config.assistant_quota.update": {
    label: "更新助手配额",
    description: "更新全局助手配额策略，不支持按用户限制。",
  },
  "config.llm.get": {
    label: "读取模型设置",
    description: "读取模型层级、来源和脱敏后的密钥状态。",
  },
  "config.llm.update": {
    label: "更新模型设置",
    description: "更新对话、向量和重排设置；密钥不会回显。",
  },
  "config.search.get": {
    label: "读取搜索设置",
    description: "读取搜索策略、质量结果和提供方可用性。",
  },
  "config.search.update": {
    label: "更新搜索设置",
    description: "替换 RAG 搜索策略；变更策略会使质量结果失效。",
  },
  "config.site_features.get": {
    label: "读取站点功能",
    description: "读取站点功能默认值和助手开关。",
  },
  "config.site_features.update": {
    label: "更新站点功能",
    description: "按当前版本更新助手服务和入口开关，需审批。",
  },
  "config.tag_groups.get": {
    label: "读取标签组",
    description: "读取已配置标签组及其标签。",
  },
  "config.tag_groups.update": {
    label: "更新标签组",
    description: "校验后替换标签组。",
  },
  "media.list": {
    label: "媒体列表",
    description: "分页查看已上传的公开媒体引用。",
  },
  "media.upload": {
    label: "上传媒体",
    description: "以 base64 上传一张图片，返回公开媒体引用；不支持删除。",
  },
  "memo.archive": {
    label: "归档闪念",
    description: "保留正文、slug、评论和历史，从列表、公开阅读、搜索和 RAG 移除。",
  },
  "memo.create": {
    label: "创建闪念草稿",
    description: "新建未公开闪念，显式发布前不公开。",
  },
  "memo.get": {
    label: "读取闪念",
    description: "按 slug 读取一条闪念；读者只看公开内容。",
  },
  "memo.list": {
    label: "闪念列表",
    description: "分页列出闪念；读者只看公开内容。",
  },
  "memo.publish": {
    label: "发布闪念",
    description: "发布后进入公开阅读、搜索和 RAG。",
  },
  "memo.restore": {
    label: "恢复闪念",
    description: "清除归档状态但不自动发布。",
  },
  "memo.unpublish": {
    label: "取消发布闪念",
    description: "退回草稿并从公开界面移除。",
  },
  "memo.update": {
    label: "更新闪念",
    description: "更新正文或元数据，保留生命周期。",
  },
  "playbook.create_draft": {
    label: "创建执念草稿",
    description: "新建执念对象草稿，批量发布前不公开。",
  },
  "playbook.diff": {
    label: "检查执念差异",
    description: "只读比较内容库、同步基线与源库，返回逐对象差异与冲突项。",
  },
  "playbook.get": {
    label: "读取执念对象",
    description: "读取对象、源文件、草稿和资源；非管理员只读公开投影。",
  },
  "playbook.list": {
    label: "执念列表",
    description: "列出主题、项目和策略；非管理员只读公开目录。",
  },
  "playbook.mirror_retry": {
    label: "重试执念镜像",
    description: "显式重试待处理或失败的镜像批次，不改变已发布 revision。",
  },
  "playbook.publish_batch": {
    label: "发布执念批次",
    description: "按既有快照、冲突和审计语义发布草稿。",
  },
  "playbook.pull": {
    label: "拉取执念内容",
    description: "从配置的源库拉取变更，按对象三方合并并返回裁决项。",
  },
  "playbook.rollback": {
    label: "回滚执念",
    description: "以 previous 投影代内容生成新的 revision 与投影代。",
  },
  "playbook.update_draft": {
    label: "更新执念草稿",
    description: "更新草稿，可校验基础 hash 或 commit。",
  },
  "playbook.withdraw": {
    label: "撤回执念草稿",
    description: "丢弃未发布草稿，保留已发布对象和审计历史。",
  },
  "post.archive": {
    label: "归档文章",
    description: "保留正文、slug、评论和历史，从列表、公开阅读、搜索和 RAG 移除。",
  },
  "post.create": {
    label: "创建文章草稿",
    description: "新建未公开文章，显式发布前不公开。",
  },
  "post.get": {
    label: "读取文章",
    description: "按 slug 读取一篇文章；读者只看公开内容。",
  },
  "post.list": {
    label: "文章列表",
    description: "分页列出文章；读者只看公开内容。",
  },
  "post.publish": {
    label: "发布文章",
    description: "发布后进入公开阅读、搜索和 RAG。",
  },
  "post.restore": {
    label: "恢复文章",
    description: "清除归档状态但不自动发布。",
  },
  "post.unpublish": {
    label: "取消发布文章",
    description: "退回草稿并从公开界面移除。",
  },
  "post.update": {
    label: "更新文章",
    description: "更新正文或元数据，保留生命周期。",
  },
  "project.archive": {
    label: "归档项目",
    description: "保留正文、slug、评论和历史，从列表、公开阅读、搜索和 RAG 移除。",
  },
  "project.create": {
    label: "创建项目草稿",
    description: "新建未公开项目，显式发布前不公开。",
  },
  "project.get": {
    label: "读取项目",
    description: "按 slug 读取一个项目；读者只看公开内容。",
  },
  "project.list": {
    label: "项目列表",
    description: "分页列出项目；读者只看公开内容。",
  },
  "project.publish": {
    label: "发布项目",
    description: "发布后进入公开阅读、搜索和 RAG。",
  },
  "project.restore": {
    label: "恢复项目",
    description: "清除归档状态但不自动发布。",
  },
  "project.unpublish": {
    label: "取消发布项目",
    description: "退回草稿并从公开界面移除。",
  },
  "project.update": {
    label: "更新项目",
    description: "更新正文或元数据，保留生命周期。",
  },
  "search.query": {
    label: "搜索内容",
    description: "在已授权文章、闪念和执念中搜索，支持关键词、RAG 模式。",
  },
  "tag.list": {
    label: "标签列表",
    description: "按公开聚合列出标签及文章、闪念、项目计数。",
  },
  "tag.rename": {
    label: "重命名标签",
    description: "将标签及后代迁移到新名称，保留图标、描述、分组和计数；需管理员确认。",
  },
  "tag.set_group": {
    label: "设置标签组",
    description: "将标签移入分组，不改变标签身份；需管理员确认。",
  },
};
