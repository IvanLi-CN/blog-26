# Style Playbook

三类对象：`topic`、`project`、`policy`。源库是唯一权威，博客是编辑器：写回只提交 canonical 源文件，派生文件（报告、指纹、分组 Skill、升级图）由源库生成，工具不重写它们。

## 可见性

没有 `content.read_private` 的调用者只拿到已发布的公开投影，其中只有 `topic` 与 `project`；`policy` 不在公开投影里，所以对他们取 policy 就是 `NOT_FOUND`。带 `content.read_private` 的 PAT 与前台管理员可读完整列表、草稿文件与 policy；也可走 `revision.*`（需 `content.history` 且具备 `content.read_private`）。

## 基线断言

更新与撤回都接受 `baseHash` 或 `baseCommit`。传了就是声明"我知道基于哪个版本改"；过期返回 `CONFLICT`，message 点名对象，`details` 为空。冲突可恢复：重新读当前版本、合并、再提交；逐条冲突项只在批次发布与合并里出现。丢掉断言硬覆盖，等于覆盖别人刚写的版本。

## 批次与回滚

- 发布是批次快照：整批成功才对公开面生效，失败不改已有投影。有冲突必须逐条决议，不给决议则整批失败。
- 批次工具把结果放在 `ok` 载荷里：只有 `data.status` 为 `published` 才算落地；`invalid`、`conflict`、`failed` 都表示整批没有生效，原因在 `data.error`。调用成功不等于发布成功。
- 撤回只丢未发布的草稿；已发布对象与审计历史保留。
- 回滚把上一个投影代重新发布成新修订，是向前的新版本，不是回滚数据库。
- 合并把源库按基线逐对象并进内容库，仍是写操作；要限定范围就显式列出对象。

## 边界

工具层没有删除 Playbook 对象的动作。一批尽量围绕一个主题：跨主题的大批次失败后，重新决议的代价很高。Playbook 的发布不改博客自有内容，反之亦然。
