# 后台管理员登录采用应用内 OIDC，Authelia 作为示例提供方

后台管理目前依赖邮箱验证码，或信任受控反向代理注入的邮箱头。为了让唯一管理员使用外部身份提供方登录，同时不把应用安全建立在网络拓扑和请求头信任上，后台登录增加应用内 OIDC 授权码流程，并在 OIDC 配置完整时默认关闭邮箱验证码；首次通过 `email == ADMIN_EMAIL` 匹配后绑定 `(iss, subject)`，之后只认绑定。公开读者仍使用既有 GitHub 登录，后台与读者身份保持独立。

Authelia 仅作为 Docker Compose 示例提供方，固定 `4.39.28` 并在文档中标注 OIDC Provider 仍为 beta。由于 Authelia 4.39 默认不把 `email` 放进 ID Token，示例使用其 `claims_policy` 注入 `email`；应用只读 ID Token，不调用 UserInfo，因此其他 OIDC 提供方必须同样在 ID Token 中包含 `email`。Authelia 不提供 RP-initiated logout，管理员登出只清应用会话，并提示前往 Authelia 门户退出。

考虑过反向代理 forward-auth（复用 `Remote-Email`）和只支持 Authelia 的固定端点；前者把安全边界交给部署拓扑，后者造成提供方锁定。也考虑过 UserInfo 回退，但本次按“只用 ID Token”的决策放弃。

OIDC Provider 配置允许在 `/admin/oidc-settings` 中运行时修改，并保存到数据库；环境变量仍是首次配置与回退来源。Client Secret 只在服务端加密存储，数据库配置优先于环境变量。这样管理员无需为每次 Provider 调整重建容器，同时保留环境变量作为可审计的部署基线。
