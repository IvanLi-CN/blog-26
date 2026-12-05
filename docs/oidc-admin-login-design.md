# 管理员 OIDC 登录与 Authelia 部署示例需求

本文整理后台管理员通过通用 OIDC 登录、以及在 Docker Compose 示例中集成 Authelia 的需求结论，并作为实现契约。持久取舍见 [ADR 0054](./adr/0054-admin-oidc-login.md)，领域术语见 [GLOSSARY.md](../GLOSSARY.md#管理与认证)。

## 目标

- 后台管理员可以通过标准 OpenID Connect 授权码流程登录，而不是只依赖邮箱验证码。
- OIDC 实现不依赖反向代理注入的请求头，也不改变公开读者的 GitHub 登录。
- 仓库提供可实际运行的 Docker Compose 示例，以 Authelia 作为示例身份提供方，并补齐部署文档。
- 现有邮箱验证码登录在未配置 OIDC 时保持可用；配置 OIDC 后默认关闭，但首次保存数据库配置且尚无 OIDC 绑定时保留为引导入口，首次 OIDC 登录创建绑定后自动关闭；显式 break-glass 开关可随时恢复。

## 范围与非目标

**范围**

- 唯一管理员的 OIDC 登录、首次身份绑定、后续登录校验与显式重置。
- 管理端登录页、登录/回调 HTTP 入口、应用会话与登出。
- OIDC 配置契约、错误处理、审计与验收。
- `docker-compose.yml` 中的可选 Authelia profile、TLS 本地示例、配置模板与部署文档。

**非目标**

- 公开读者 OIDC 登录；读者继续使用既有 GitHub 登录。
- 多管理员、通用角色系统、按 OIDC groups 授予权限。
- Authelia forward-auth / `Remote-Email` 信任链改造。
- RP-initiated logout、back-channel logout、UserInfo 回退。
- 由应用管理 IdP 用户、密码、注册或密码重置。

## 已确认决策

| 决策点 | 结论 |
| --- | --- |
| 登录面 | 仅后台/Console 管理员登录；公开读者身份不变 |
| 集成方式 | 应用内 OIDC RP，授权码 + PKCE S256 |
| 提供方 | 通用单 OIDC 提供方，通过 discovery 发现端点；Authelia 仅作示例 |
| 管理员授权 | 首次 `email == ADMIN_EMAIL` 匹配后绑定 `(iss, subject)`；之后只认绑定 |
| 现有邮箱验证码 | OIDC 配置完整且已有绑定时默认禁用；首次绑定前保留引导入口；显式 break-glass 可恢复 |
| 登录入口 | 新增 `/admin/login` 页面，展示 SSO 入口与错误状态 |
| 登出 | 只清应用会话，并提供前往 Authelia 门户登出的链接 |
| Compose 位置 | 原 `docker-compose.yml` 增加 `authelia` profile，默认启动行为不变 |
| Authelia 版本 | 固定 `authelia/authelia:4.39.28`；接受 OIDC Provider beta |
| 本地 TLS | Caddy 自签 + `auth.example.com` / `blog.example.com` + hosts；生产差异写入文档 |
| Claims 来源 | 只读 ID Token；Authelia 通过 `claims_policy` 注入 `email`，不调用 UserInfo |

## 身份与授权

### REQ-OIDC-001 — 单一管理员与身份隔离

- 系统只保留一个管理员账号；OIDC 登录不得引入第二个管理员或通用角色。
- OIDC 身份只有在满足管理员授权规则时才可建立后台会话；不满足规则的身份必须被拒绝，不得创建普通用户记录或前台身份。
- 后台 OIDC 登录与公开读者的 GitHub 登录、前台用户身份、管理员 GitHub 绑定互相独立，不因邮箱、昵称或 subject 相同自动合并。

### REQ-OIDC-002 — 首次绑定

- 当管理员账号尚无 OIDC 绑定时，登录必须同时满足：
  - ID Token 的 `email` 存在，且与 `ADMIN_EMAIL` 大小写不敏感地相等；
  - `email_verified` 若存在，不得为 `false`；
  - `iss`、`sub` 非空。
- 满足条件后，系统把 `(iss, sub)` 持久绑定到唯一管理员账号，并记录审计事件；绑定完成后才创建后台会话。
- 若唯一管理员用户记录尚不存在，首次绑定必须创建该记录；不得因此创建第二个管理员或普通用户。
- 首次绑定不得要求管理员先登录后台，也不得依赖反向代理请求头。

### REQ-OIDC-003 — 后续登录

- 已存在绑定时，只接受 `iss` 与 `sub` 完全匹配的身份；ID Token 中的邮箱、昵称、头像变化不影响绑定。
- 若同一邮箱对应不同 `subject`，必须拒绝登录，不得自动换绑。
- 若绑定中的 `iss` 与当前配置的 issuer 不一致，必须拒绝并提示需要显式重置。
- 绑定重置必须由文档化的显式运维操作完成；不得通过修改邮箱、重新登录或删除用户自动换绑。重置操作必须记录审计事件。

## 登录流程与会话

### REQ-OIDC-004 — 登录入口

- `/admin/login` 必须可作为未认证页面访问，展示 SSO 登录按钮；OIDC 未配置时展示邮箱验证码入口和 OIDC 不可用说明。
- 未认证访问其他 `/admin/*` 页面时，前端跳转到 `/admin/login?returnTo=...`；后台 API 返回 401。
- `returnTo` 只接受同源 `/admin/*` 路径；拒绝协议相对 URL、外部 origin 和包含凭据的 URL。登录成功后回到该路径，否则回到 `/admin/dashboard`。

### REQ-OIDC-005 — 授权码流程

- 登录必须使用 OIDC Authorization Code Flow，并强制 PKCE S256。
- 发起登录时生成一次性 `state`、`nonce` 和 PKCE verifier，绑定当前浏览器，设置短有效期（不超过 10 分钟）。服务端只保存 `state` 哈希；`nonce` 与 verifier 为完成回调校验和 token 交换而在 attempt 记录中短期保存，回调后立即失效。
- 回调必须校验 `state`、`nonce`、授权码、浏览器绑定和有效期；重放、过期、缺失或不匹配必须拒绝。
- 回调地址必须与注册的 `redirect_uri` 精确匹配；生产必须使用 HTTPS。
- 后端通过 discovery 获取授权、token 与 JWKS 端点；issuer 在规范化尾随斜杠后必须与配置一致，端点必须为 HTTPS。

### REQ-OIDC-006 — ID Token 校验

- 必须校验签名、`iss`、`aud`、`exp`、`iat`、`nonce` 和 `sub`；存在 `azp` 时必须与 client id 一致；允许不超过 60 秒的时钟偏差。
- 只接受非对称签名算法（至少 RS256）；拒绝 `none` 和不受支持的算法。
- JWKS 必须缓存；遇到未知 `kid` 时允许刷新一次，刷新失败则拒绝登录。
- 只读取 ID Token 中的 claims。不得调用 UserInfo，不得把 access token 或 refresh token 持久化、写入日志或放入 URL。
- 提供方必须在 ID Token 中包含 `email`。缺少 `email` 时登录失败并返回明确错误；这是已确认的兼容性约束，其他 OIDC 提供方必须支持该行为。
- `groups` 或其他角色 claim 不参与管理员授权；示例 `claims_policy` 不需要注入 `groups`。

### REQ-OIDC-007 — 会话

- 登录成功后必须创建新的后台会话并轮换会话标识，复用现有 `sessions` 表和 `session_id` HttpOnly cookie。
- 会话有效期沿用现有 7 天固定期限；生产 HTTPS 下 cookie 必须带 `Secure`，并保持 `SameSite=Lax`。
- 管理员通过 OIDC 登录后，既有 `frontend-auth/admin-start` 前台管理员身份流程必须继续可用，不新增前台 OIDC 入口。
- 登录失败不得创建或延长会话；已有有效会话不因一次失败的回调被清除。

### REQ-OIDC-008 — 登出

- 登出必须删除服务端会话并清除 `session_id` cookie，然后跳转 `/admin/login`。
- 由于 Authelia 不提供 `end_session_endpoint`，应用不得伪造标准单点登出；登录页或登出完成页必须提供前往 Authelia 门户的链接，并说明 IdP 会话可能仍然有效。
- 文档必须写明：在 Authelia 门户登出、或在应用登出，均只结束各自一侧的会话；需要同时结束两边。

## 现有登录方式

### REQ-OIDC-009 — 邮箱验证码的开关

- 当 OIDC 配置完整且已存在 OIDC 绑定时，邮箱验证码登录默认禁用；`sendAdminCode` 与 `verifyCode` 必须在服务端拒绝，而不能只隐藏前端入口。
- 首次保存数据库 OIDC 配置且尚无绑定时，邮箱验证码暂时保留，避免管理员在首次 OIDC 绑定前被锁死；首次 OIDC 登录创建绑定后自动关闭。
- 设置 `ADMIN_EMAIL_OTP_ENABLED=true` 可显式恢复邮箱验证码登录，作为临时 break-glass；成功使用时必须记录审计事件，文档必须说明其临时性。`ADMIN_EMAIL_OTP_ENABLED=false` 则始终关闭。
- 当 OIDC 配置不完整时，不得部分启用 OIDC；保持现有邮箱验证码行为，并在登录页显示 OIDC 不可用说明。
- 启用或关闭 OIDC 不删除已存在的后台会话记录；首次 OIDC 绑定创建后，未绑定 OIDC 的旧邮箱验证码会话会失去管理员权限。部署步骤必须提示先完成 OIDC 登录或保留临时 break-glass。

## 配置契约

OIDC 只在下列必需项全部有效时启用；部分配置视为未配置，并输出可观察的警告。

| 配置 | 必需 | 默认 | 说明 |
| --- | --- | --- | --- |
| `OIDC_ISSUER_URL` | 是 | 无 | 提供方 issuer，必须 HTTPS 且无尾随斜杠；用于 discovery 与 `iss` 校验 |
| `OIDC_CLIENT_ID` | 是 | 无 | 管理员登录客户端 ID |
| `OIDC_CLIENT_SECRET` | 是 | 无 | confidential client 密钥；只允许服务端读取 |
| `OIDC_REDIRECT_URI` | 是 | 无 | 绝对回调地址，必须与 IdP 注册值精确一致 |
| `OIDC_SCOPES` | 否 | `openid profile email` | 不请求仓库、离线或管理权限 |
| `OIDC_ADMIN_EMAIL` | 否 | `ADMIN_EMAIL` | 首次绑定使用的管理员邮箱；必须与 `ADMIN_EMAIL` 相同 |
| `OIDC_PORTAL_URL` | 否 | `OIDC_ISSUER_URL` | 登出提示中跳转的 Authelia 门户 |
| `OIDC_PROVIDER_NAME` | 否 | `SSO` | 登录按钮显示的身份提供方名称 |
| `ADMIN_EMAIL_OTP_ENABLED` | 否 | OIDC 完整且有绑定时 `false`；首次绑定前或未配置时 `true` | 邮箱验证码 break-glass 开关 |
| `ADMIN_OIDC_SETTINGS_MASTER_KEY` | 否 | 回退到 `LLM_SETTINGS_MASTER_KEY` | 加密管理后台保存的 Client Secret |

- 生产环境 `OIDC_ISSUER_URL` 与 `OIDC_REDIRECT_URI` 必须为 HTTPS；本地示例通过 Caddy 提供 HTTPS。
- `OIDC_REDIRECT_URI` 必须位于当前 Console 可信 origin 下；管理后台保存时按 `SITE_URL`、`PUBLIC_SITE_URL`、`PUBLIC_API_BASE_URL`、`CONSOLE_URL` 校验，环境变量配置由部署方保证。
- client 使用 `client_secret_basic` 认证；不支持 public client。
- 配置错误不得回退到不安全的默认值，也不得把 client secret 暴露给前端。

### 管理后台配置页

- `/admin/oidc-settings` 提供 OIDC Provider 的运行时配置页，字段与上面的环境变量契约一致。
- 未保存数据库配置时，页面展示环境变量值；保存后数据库记录优先，环境变量仅作为回退与首次配置来源。
- 页面可清除数据库中的 Client Secret，并回退到 `OIDC_CLIENT_SECRET`；清除整个数据库记录后恢复为环境变量配置。
- Client Secret 使用 `ADMIN_OIDC_SETTINGS_MASTER_KEY` 加密后写入数据库；未配置时回退到 `LLM_SETTINGS_MASTER_KEY`。两个密钥都缺失时，页面仍可编辑非密钥字段，但不能保存新的 Client Secret。
- 管理员邮箱固定取自 `ADMIN_EMAIL`，配置页只读展示；首次绑定仍要求 ID Token 的 `email` 与之匹配。
- 保存或恢复配置后，下一次登录立即使用新配置；会话记录不会被删除。首次 OIDC 绑定创建后，未绑定 OIDC 的旧邮箱验证码会话会失去管理员权限。

## 安全与失败处理

### REQ-OIDC-010 — 请求与回跳安全

- `/api/admin-auth/oidc/start` 必须校验受信任 origin；`/callback` 只接受 GET，并依赖一次性 `state`、`nonce`、PKCE 与浏览器绑定完成校验，不把 `Origin` 头作为回跳成功的唯一依据。
- 登录发起、回调和失败路径必须具备基本限流，防止 state 堆积和暴力重放。
- 不得把授权码、ID Token、access token、client secret 或完整 claims 写入日志、错误响应、重定向 URL 或客户端存储。
- 错误响应使用稳定错误码，不泄露管理员邮箱是否存在、绑定详情或其他账号资料。

### REQ-OIDC-011 — 可用性与审计

- IdP 不可用、discovery 失败、JWKS 失败或 token 端点超时，必须让登录失败并显示可重试状态；不得自动启用邮箱验证码。
- 已有后台会话在 IdP 故障期间保持有效，直到自身过期或被显式登出。
- 必须记录不含令牌的审计事件：绑定创建、绑定重置、OIDC 登录成功/失败、非管理员身份被拒绝、break-glass 使用。
- 现有 `Remote-Email`/`SSO_EMAIL_HEADER_NAME` 信任路径保持独立；OIDC 功能不得依赖它，文档必须继续说明该路径只在代理强制覆盖请求头且应用端口不直接暴露时成立。

## Authelia Compose 示例与部署文档

### REQ-OIDC-012 — Compose 形态

- 原 `docker-compose.yml` 增加 `authelia` profile；默认 `docker compose up` 不启动 Authelia，现有开发流程不变。
- profile 至少包含：
  - `authelia`：`authelia/authelia:4.39.28`，不直接发布 9091；
  - `authelia-proxy`：Caddy 2，发布 `8443:443`，为 `auth.example.com` 与 `blog.example.com` 提供本地 TLS；
  - `blog`：在 profile 下获得 OIDC 环境变量和 `https://blog.example.com:8443` 的公开 origin。
- 使用 Caddy `tls internal` 自签证书；文档必须说明 hosts 条目、信任 Caddy 本地 CA、访问端口和浏览器证书警告的处理。
- Authelia 使用内置 healthcheck；不得用镜像内不存在的 `curl` 覆盖。
- 运行时状态、密钥和 SQLite 数据库放在 `authelia-runtime/`（已被 git 忽略）；提交的配置模板放在 `deploy/authelia/`。
- 不提交真实密钥、真实密码哈希或可用的默认凭据；示例用户文件只提供占位值和生成命令。

### REQ-OIDC-013 — Authelia 配置

- Authelia 必须通过 HTTPS 提供服务；issuer 由请求的 `Host` 与 `X-Forwarded-Proto` 推导，Caddy 必须正确传递这两个头。
- 最小配置必须覆盖：
  - `server.address: tcp://:9091`；
  - `storage.local` SQLite 与 `storage.encryption_key`；
  - 内存 session、`session.secret`、cookie domain 与 `authelia_url: https://auth.example.com:8443`；
  - file authentication backend 与 `users_database.yml`；
  - `identity_validation.reset_password.jwt_secret`；
  - OIDC `hmac_secret`、RSA JWKS、`enforce_pkce: always`；
  - client `client_id`、`client_secret`、精确 `redirect_uris`、`scopes: [openid, profile, email]`、`token_endpoint_auth_method: client_secret_basic`、`pkce_challenge_method: S256`；
  - `claims_policy` 将 `email`、`email_verified`、`preferred_username`、`name` 放入 ID Token。
- OIDC client 的 `redirect_uris` 必须与应用的 `OIDC_REDIRECT_URI` 完全一致，示例为 `https://blog.example.com:8443/api/admin-auth/oidc/callback`。
- 文档必须说明 Authelia OIDC Provider 仍是 beta，固定版本升级前必须阅读 release notes 并回归登录流程。

### REQ-OIDC-014 — 部署文档

- 新增部署文档，至少包含：
  - 本地一键启动步骤、hosts、证书信任、密钥与用户密码哈希生成；
  - 首次 OIDC 绑定、后续登录、绑定重置；
  - 登出与 Authelia 门户登出的区别；
  - 生产替换项：真实域名、真实 TLS、反向代理、PostgreSQL/Redis 可选升级、备份与密钥轮换、禁用直接端口暴露；
  - 故障排查：discovery issuer 不一致、`X-Forwarded-Proto` 错误、回调地址不匹配、缺少 `email` claim。
- README 的部署章节必须链接该文档；compose 文件中的注释必须指向同一文档。
- 生产文档不得声称 Authelia 提供 RP-initiated logout，也不得建议使用 `latest` 标签。

## 验收标准

1. OIDC 配置完整且已有绑定时，`/admin/login` 只展示 SSO 入口；邮箱验证码接口在服务端被拒绝。
2. 首次登录按 `email == ADMIN_EMAIL` 建立 `(iss, sub)` 绑定；第二次登录在邮箱变化后仍成功。
3. 已存在绑定时，不同 `sub`、错误 `iss`、过期/重放 `state`、错误 `nonce`、错误 `aud`、无效签名或缺失 `email` 均被拒绝，且不创建会话。
4. 非管理员 OIDC 身份被拒绝，不创建用户或前台身份；错误信息不泄露绑定详情。
5. 显式重置绑定后，下一次邮箱匹配可以重新绑定；未重置时不得自动换绑。
6. 登出删除应用会话并清除 cookie；页面提供 Authelia 门户链接；不调用不存在的 `end_session_endpoint`。
7. `ADMIN_EMAIL_OTP_ENABLED=true` 时邮箱验证码恢复可用；未设置时在 OIDC 完整且已有绑定时不可用，首次绑定前保留引导入口。
8. OIDC 配置不完整时，邮箱验证码保持现有行为，OIDC 入口显示不可用说明。
9. `docker compose --profile authelia up` 启动后，`https://auth.example.com:8443/.well-known/openid-configuration` 的 issuer 与 `OIDC_ISSUER_URL` 完全一致，浏览器可完成登录并回到管理端；默认 `docker compose up` 行为不变。
10. 文档中的生成命令可产出可用的 Authelia 配置；仓库不包含真实密钥或可用默认密码。
11. 单元测试覆盖 ID Token 校验、state/nonce/PKCE、绑定与重置；HTTP 集成测试覆盖登录页、start/callback、登出与 OTP 开关；测试不依赖真实 IdP。

## 实现默认（已确认）

以下默认值已确认，按此实现。

- 后台会话沿用 7 天，不新增滑动续期。
- 非管理员 OIDC 身份直接拒绝，不创建普通用户。
- 绑定重置只提供文档化的运维命令/数据库操作，不新增管理 UI。
- 本地示例使用 Caddy 同时代理 `auth.example.com` 与 `blog.example.com`，端口 `8443`。
- 配置模板放在 `deploy/authelia/`，运行时数据放在 `authelia-runtime/`。
- 部署文档放在 `docs/runbooks/oidc-authelia-deployment.md`。
- 启用 OIDC 不自动撤销既有后台会话；运维在切换时清理或等待过期。
