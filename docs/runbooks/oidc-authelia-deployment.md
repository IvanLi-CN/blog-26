# 管理员 OIDC 登录：Authelia 示例部署

本文说明如何用仓库自带的 Docker Compose profile 启动 Authelia 4.39.28，作为后台管理员 OIDC 登录的示例身份提供方，并说明本地 TLS、首次绑定、登出、生产替换和故障排查。

Authelia 的 OpenID Connect 1.0 Provider 在 4.39 仍是 beta。示例固定使用 `authelia/authelia:4.39.28`，不要改成 `latest`；升级前必须阅读 Authelia release notes，并回归本文第 3 节与第 4 节的登录检查。

## 1. 组件与边界

| 组件 | 作用 | 位置 |
| --- | --- | --- |
| `blog` | Astro SSR Console 与后台 SPA，OIDC Relying Party | 现有 compose 服务 |
| `authelia` | OIDC Provider，容器内监听 `9091`，不发布到宿主机 | `docker-compose.yml` 的 `authelia` profile |
| `authelia-proxy` | Caddy 2，本地 TLS 终结与两个域名反向代理，发布 `8443:443` | 同一 profile |
| `redis` | 现有缓存服务 | 现有 compose 服务 |

默认 `docker compose up` 只启动 `blog` 与 `redis`，行为不变。只有显式加 `--profile authelia` 才会启动 Authelia 和 Caddy。

应用侧 OIDC 配置完整且已有绑定时，邮箱验证码登录默认关闭；首次保存数据库配置但尚无绑定时暂时保留，避免首次绑定前被锁死，首次 OIDC 登录后自动关闭。`ADMIN_EMAIL_OTP_ENABLED=true` 只用于临时 break-glass；显式设为 `false` 会始终关闭。OIDC 配置不完整且未显式设置该变量时，应用保持邮箱验证码可用，并显示 OIDC 不可用说明。

## 2. 本地启动

### 2.1 前置条件

- Docker Compose v2（需要 `host-gateway`、`docker compose cp`）。
- 宿主机端口 `8443`、`25090`、`6379` 可用。
- 仓库根目录可执行 `bun`，用于绑定重置命令。
- 不要先把整个 profile 启动再补密钥；Authelia 缺少密钥或用户数据库时会直接退出。

### 2.2 hosts 条目

浏览器和宿主机命令行都需要把两个示例域名解析到本机：

```text
127.0.0.1 auth.example.com blog.example.com
```

macOS / Linux 可追加：

```bash
sudo sh -c 'printf "127.0.0.1 auth.example.com blog.example.com\n" >> /etc/hosts'
```

确认：

```bash
getent hosts auth.example.com blog.example.com   # Linux
dscacheutil -q host -a name auth.example.com     # macOS
```

### 2.3 运行时目录与密钥

运行时数据放在 `authelia-runtime/data/`，该目录已被 `.gitignore` 忽略。配置模板只读挂载，不要修改运行中的容器内文件。

```bash
mkdir -p authelia-runtime/data/secrets authelia-runtime/public
cp deploy/authelia/users_database.yml.example authelia-runtime/data/users_database.yml
```

生成 Authelia 需要的四个随机密钥：

```bash
for name in storage_encryption_key session_secret reset_password_jwt_secret oidc_hmac_secret; do
  openssl rand -hex 32 > "authelia-runtime/data/secrets/$name"
done
chmod 700 authelia-runtime/data/secrets
chmod 600 authelia-runtime/data/secrets/*
```

生成 OIDC 的 RSA JWKS 私钥（2048 位，PKCS#8 PEM）：

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 \
  -out authelia-runtime/data/secrets/oidc_jwks.pem
chmod 600 authelia-runtime/data/secrets/oidc_jwks.pem
```

`storage_encryption_key` 用于加密 SQLite 中的敏感数据；丢失后已有数据库无法解密，必须和数据库一起备份。

### 2.4 管理员密码哈希

用 Authelia 自带命令生成 argon2id 哈希，不要把明文密码写进仓库或 compose：

```bash
docker run --rm authelia/authelia:4.39.28 \
  authelia crypto hash generate argon2 --variant argon2id --password '替换为你的管理员密码'
```

命令输出中的 `Digest:` 行就是哈希。把它替换到 `authelia-runtime/data/users_database.yml`：

```yaml
users:
  admin:
    disabled: false
    displayname: 'Blog Admin'
    password: '$argon2id$v=19$m=65536,t=3,p=4$...'
    email: 'admin@example.com'
    groups:
      - 'admins'
```

`email` 必须与 `.env` 中的 `OIDC_ADMIN_EMAIL` 和 `ADMIN_EMAIL` 一致，首次登录才能完成绑定。用户名 `admin` 是 Authelia 登录页的账号，不要求与邮箱前缀相同。

### 2.5 OIDC client secret

Authelia 保存 client secret 的哈希，应用保存明文。先生成一对：

```bash
docker run --rm authelia/authelia:4.39.28 \
  authelia crypto hash generate pbkdf2 --variant sha512 \
  --random --random.length 72 --random.charset rfc3986
```

输出包含 `Random Password:` 和 `Digest:` 两行：

- `Random Password:` 的值写入 `.env` 的 `OIDC_CLIENT_SECRET`。
- `Digest:` 的值写入 `authelia-runtime/data/secrets/oidc_client_secret_hash`。

写入哈希时使用单引号或编辑器，避免 shell 展开 `$`：

```bash
printf '%s' '$pbkdf2-sha512$310000$...' \
  > authelia-runtime/data/secrets/oidc_client_secret_hash
chmod 600 authelia-runtime/data/secrets/oidc_client_secret_hash
```

两边的值不能互换：Authelia 配置里是哈希，应用环境变量里是明文。更换 client secret 时必须同时更新两边并重启两个服务。

### 2.6 `.env`

`deploy/authelia/.env.example` 是可直接追加到项目根目录 `.env` 的模板。已有 `.env` 时不要覆盖，手动追加 OIDC 段落并替换占位值。

如果宿主机用户不是 UID/GID 1000，追加容器运行身份，避免宿主机执行绑定重置时无法写 `docker-data/sqlite.db`：

```bash
printf 'APP_UID=%s\nAPP_GID=%s\nPUID=%s\nPGID=%s\n' \
  "$(id -u)" "$(id -g)" "$(id -u)" "$(id -g)" >> .env
```

```bash
cp deploy/authelia/.env.example .env   # 仅在没有 .env 时使用
```

必须核对的值：

| 变量 | 示例 | 说明 |
| --- | --- | --- |
| `OIDC_ISSUER_URL` | `https://auth.example.com:8443` | 必须 HTTPS，且与 discovery 的 `issuer` 在规范化尾随斜杠后一致 |
| `OIDC_CLIENT_ID` | `blog` | 与 Authelia `client_id` 一致 |
| `OIDC_CLIENT_SECRET` | 生成的随机明文 | 与 Authelia 保存的哈希对应 |
| `OIDC_REDIRECT_URI` | `https://blog.example.com:8443/api/admin-auth/oidc/callback` | 与 Authelia `redirect_uris` 精确匹配 |
| `OIDC_SCOPES` | `openid profile email` | 不要请求仓库、离线或管理权限 |
| `OIDC_ADMIN_EMAIL` | `admin@example.com` | 首次绑定使用的管理员邮箱；必须与 `ADMIN_EMAIL` 相同 |
| `OIDC_PORTAL_URL` | `https://auth.example.com:8443` | 登出提示中的 Authelia 门户 |
| `OIDC_PROVIDER_NAME` | `Authelia` | 登录按钮显示的身份提供方名称 |
| `ADMIN_OIDC_SETTINGS_MASTER_KEY` | 长随机字符串 | 加密管理后台保存的 Client Secret；未设置时回退到 `LLM_SETTINGS_MASTER_KEY` |
| `LLM_SETTINGS_MASTER_KEY` | 长随机字符串 | 生产环境必需；加密后台保存的 LLM API Key |
| `PUBLIC_API_BASE_URL` | `https://blog.example.com:8443` | 公开 API 与媒体 facade 的 origin |
| `PUBLIC_MEDIA_IMAGOR_BASE_URL` | `http://imagorvideo:8000` | Imagor 处理器地址；示例未部署 Imagor 时媒体处理不可用 |
| `PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL` | `http://blog:25090` | Imagor 回源使用的 blog 内部地址 |
| `PUBLIC_MEDIA_INTERNAL_SOURCE_SECRET` | 长随机字符串 | 媒体内部源签名密钥 |
| `ADMIN_EMAIL_OTP_ENABLED` | 未设置 | OIDC 完整时默认关闭；仅在需要临时回退时设为 `true` |
| `SITE_URL` | `https://blog.example.com:8443` | 后台 Console 的公开 origin |
| `PUBLIC_SITE_URL` | `https://blog.example.com:8443` | 公开站点 origin |
| `TRUST_PROXY_FORWARD_HEADERS` | `true` | 仅在应用位于受控代理之后时启用 |
| `COOKIE_SECURE` | `true` | HTTPS 下会话 cookie 带 `Secure` |

Linux 上建议把 `PUID` / `PGID` 设为当前用户，避免 `authelia-runtime` 被容器改成其他属主：

```bash
printf 'PUID=%s\nPGID=%s\n' "$(id -u)" "$(id -g)" >> .env
```

### 2.7 启动顺序与 Caddy 本地 CA

应用容器需要通过 HTTPS 访问 `https://auth.example.com:8443` 完成 discovery、JWKS 和 token 交换，因此 blog 容器必须信任 Caddy 的内部 CA。推荐先启动 Authelia 与 Caddy，导出 CA，再启动 blog：

```bash
docker compose --profile authelia up -d authelia authelia-proxy
```

等待 Authelia 健康检查通过：

```bash
docker compose --profile authelia ps
docker compose --profile authelia logs -f authelia
```

导出 Caddy 根证书：

```bash
# If the blog already started once, Docker may have created this directory as root.
sudo chown -R "$(id -u):$(id -g)" authelia-runtime/public
docker compose cp authelia-proxy:/data/caddy/pki/authorities/local/root.crt \
  ./authelia-runtime/public/caddy-root.crt
# The blog container runs as UID 1000; the copied file is root-only by default.
chmod 644 ./authelia-runtime/public/caddy-root.crt
```

如果提示容器内文件不存在，说明 Caddy 尚未完成首次启动；查看 `docker compose --profile authelia logs authelia-proxy`，等 Caddy 开始监听后重试。

`blog` 服务已经把 `./authelia-runtime/public` 以只读方式挂载到 `/etc/ssl/caddy-local`，并设置 `NODE_EXTRA_CA_CERTS=/etc/ssl/caddy-local/caddy-root.crt`；IdP 密钥不进入 blog 容器。然后启动完整 profile：

```bash
docker compose --profile authelia up -d
```

需要前台观察日志时，使用同一条命令去掉 `-d`：`docker compose --profile authelia up`。

如果先执行了完整的 `up`，blog 可能在 CA 文件出现前就启动；导出 CA 后执行：

```bash
docker compose restart blog
```

Caddy 首次启动会在 `authelia-runtime/caddy/` 下生成内部 CA。删除该目录会重新生成 CA，宿主机和 blog 容器都必须重新信任。

### 2.8 信任 Caddy 本地 CA

只把 `authelia-runtime/public/caddy-root.crt` 加入信任，不要关闭浏览器或系统的证书校验。

macOS：

```bash
sudo security add-trusted-cert -d -r trustRoot \
  -k /Library/Keychains/System.keychain \
  ./authelia-runtime/public/caddy-root.crt
```

Debian / Ubuntu：

```bash
sudo cp ./authelia-runtime/public/caddy-root.crt \
  /usr/local/share/ca-certificates/blog-local-caddy.crt
sudo update-ca-certificates
```

Firefox 使用独立证书库，需要在“设置 → 隐私与安全 → 证书 → 查看证书 → 证书颁发机构”中手动导入同一个 `caddy-root.crt`。Chrome / Edge 在 macOS 使用系统证书库；Linux Chromium 使用 NSS 数据库，不会读取 `/etc/ssl/certs`：

```bash
# Debian / Ubuntu 可先安装 libnss3-tools
certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n "Blog local Caddy" \
  -i ./authelia-runtime/public/caddy-root.crt
# Chromium M146+ 使用 $HOME/.local/share/pki/nssdb
```

若仍提示证书错误，重启浏览器。

### 2.9 验证 issuer 与端口

```bash
curl --cacert ./authelia-runtime/public/caddy-root.crt \
  https://auth.example.com:8443/.well-known/openid-configuration \
  | jq '{issuer, authorization_endpoint, token_endpoint, jwks_uri}'
```

`issuer` 在去掉一个尾随斜杠后必须等于 `https://auth.example.com:8443`，不能是 `http`、不能缺少 `:8443`。

确认 `9091` 没有发布到宿主机：

```bash
# 应返回 "no port 9091/tcp ..." 错误；若打印 host:port->9091/tcp 则已发布
docker compose --profile authelia port authelia 9091 || true
lsof -nP -iTCP:9091 -sTCP:LISTEN                       # 应无输出
```

确认默认启动不包含 Authelia：

```bash
docker compose config --services
```

## 3. 首次登录与绑定

1. 打开 `https://blog.example.com:8443/admin/login`。
2. 点击 SSO 入口，浏览器跳转到 `https://auth.example.com:8443/`。
3. 用 `users_database.yml` 中的 `admin` 和上一步设置的密码登录。示例只配置 `one_factor`，不要求 TOTP。
4. Authelia 显示授权确认页时选择同意，浏览器回到 `https://blog.example.com:8443/api/admin-auth/oidc/callback`。
5. 应用校验 ID Token 的 `iss`、`aud`、`exp`、`iat`、`nonce`、签名和 `email`。首次登录要求 `email` 与 `OIDC_ADMIN_EMAIL` 大小写不敏感地相等，`email_verified` 不为 `false`，且 `iss`、`sub` 非空。
6. 校验通过后，应用把 `(iss, sub)` 绑定到唯一管理员账号并创建后台会话。管理员用户记录不存在时会创建该记录；不会创建第二个管理员或普通用户。

绑定失败时不会创建会话。常见原因是邮箱不一致、Authelia 用户数据库里的 `email` 拼写错误，或 client 没有请求 `email` scope。

## 4. 后续登录

已存在绑定时，应用只比较 ID Token 的 `iss` 和 `sub`。Authelia 用户数据库里的邮箱、显示名变化不会自动换绑，也不会导致登录失败。

如果同一邮箱对应了新的 `sub`，应用拒绝登录并保留原绑定。若 `OIDC_ISSUER_URL` 改变，旧绑定的 `iss` 不再匹配，也必须显式重置。

## 5. 绑定重置

绑定重置是文档化的运维操作，不通过修改邮箱、删除用户或重新登录自动完成。在仓库根目录执行：

```bash
DB_PATH=./docker-data/sqlite.db bun run admin:oidc:reset --force
```

如果应用使用其他数据库路径，先设置对应的 `DB_PATH`。命令会删除管理员 OIDC 绑定并记录审计事件；下一次满足 `email == OIDC_ADMIN_EMAIL` 的登录会重新绑定。

不要手工改数据库或删除管理员用户来“重置”。需要更换 Authelia 账号时，先重置绑定，再用新账号登录；新账号的邮箱仍必须等于 `OIDC_ADMIN_EMAIL`。

## 6. 登出

应用登出只结束应用侧会话：

- 删除服务端会话并清除 `session_id` cookie。
- 跳转 `/admin/login`。
- 登录页提供 Authelia 门户链接，并提示 IdP 会话可能仍然有效。

Authelia 门户登出只结束 IdP 会话：

- 打开 `https://auth.example.com:8443/`，选择登出。
- 应用侧会话仍然有效，直到应用登出或 7 天过期。

启用或关闭 OIDC 不会删除既有应用会话记录。首次 OIDC 绑定创建后，未绑定 OIDC 的旧邮箱验证码会话会失去管理员权限；切换认证方式时，先用 OIDC 完成一次绑定，再清理 `sessions` 中对应管理员的行，或临时启用 break-glass。

Authelia 4.39 不提供 RP-initiated logout，也没有 `end_session_endpoint`。应用不会伪造标准单点登出，也不会调用不存在的端点。需要同时结束两边时，先在应用登出，再到 Authelia 门户登出；反过来操作同理。

## 7. 在管理后台修改 OIDC Provider

部署后打开 `/admin/oidc-settings`，可以修改 Provider 名称、Issuer、Client ID、Client Secret、Redirect URI、Scopes 和门户 URL。保存后立即生效，不需要重启应用。

- 首次部署仍建议先用环境变量完成配置；配置页会显示环境变量值。
- 保存后数据库配置优先，环境变量作为回退。
- 修改 Client Secret 需要 `ADMIN_OIDC_SETTINGS_MASTER_KEY`，或已有的 `LLM_SETTINGS_MASTER_KEY`。
- “恢复环境变量配置”会删除数据库记录；若环境变量不完整，OIDC 会关闭并回退到邮箱验证码。
- 管理员邮箱仍由 `ADMIN_EMAIL` 固定，不能在配置页修改。

## 8. 生产替换

### 8.1 域名与 TLS

把示例域名替换为真实域名，至少同步修改：

- `.env` 中的 `OIDC_ISSUER_URL`、`OIDC_REDIRECT_URI`、`OIDC_PORTAL_URL`、`SITE_URL`、`PUBLIC_SITE_URL`、`PUBLIC_API_BASE_URL`、`PUBLIC_MEDIA_IMAGOR_BASE_URL`、`PUBLIC_MEDIA_INTERNAL_SOURCE_BASE_URL`。
- `deploy/authelia/configuration.yml` 中的 `session.cookies[].domain`、`authelia_url`、`redirect_uris`。
- `deploy/authelia/Caddyfile` 的站点地址。

生产不要使用 `tls internal`。改用 ACME、企业 CA 或已有反向代理签发的证书，并移除 `/etc/hosts` 条目和本地 CA 信任。`OIDC_ISSUER_URL` 与 `OIDC_REDIRECT_URI` 必须是 HTTPS。

### 8.2 反向代理与网络

Authelia 通过 `X-Forwarded-Proto` 和 `X-Forwarded-Host` 推导 issuer。生产反向代理必须：

- 传递原始 `Host`，或显式设置 `X-Forwarded-Host`，包含非 443 端口。
- 设置 `X-Forwarded-Proto: https`。
- 不要允许客户端直接覆盖这些头；只信任自己的代理。
- 只让代理访问 `authelia:9091`，不要把 `9091` 发布到宿主机或公网。
- 把 Authelia 和 blog 放在私有网络；公网只暴露反向代理的 443。

本地 compose 仍发布 `25090:25090` 方便开发。生产应删除该端口映射，只让 Caddy 通过 compose 网络访问 `blog:25090`。`TRUST_PROXY_FORWARD_HEADERS=true` 只有在应用端口不直接暴露、代理强制覆盖请求头时才成立；否则客户端可以伪造转发头。

### 8.3 PostgreSQL / Redis（可选）

单实例示例使用 SQLite 与内存 session。多副本或需要独立备份时，可改为：

- `storage.postgres` 保存 OIDC 授权码、令牌和会话元数据。
- `session.redis` 保存 Authelia 会话；多个 Authelia 实例共享同一 Redis。

这不是本地示例的必需项。启用后要同时备份 PostgreSQL/Redis 持久化数据，并把数据库密码放在 `_FILE` 环境变量或 secret manager 中，不要写进 compose。

### 8.4 备份与密钥轮换

必须备份：

- `authelia-runtime/data/db.sqlite3`（或 PostgreSQL 数据库）。
- `authelia-runtime/data/users_database.yml`。
- `authelia-runtime/data/secrets/` 下的所有密钥，尤其是 `storage_encryption_key`。
- `authelia-runtime/caddy/`（本地 CA 和证书；生产使用外部证书时按实际证书目录备份）。
- 项目 `.env` 中的 `OIDC_CLIENT_SECRET` 和 `JWT_SECRET`。

SQLite 备份建议先停 Authelia 或使用：

```bash
sqlite3 authelia-runtime/data/db.sqlite3 \
  ".backup 'authelia-runtime/data/backup.sqlite3'"
```

不要直接复制正在写入的文件。

轮换规则：

| 密钥 | 影响 | 做法 |
| --- | --- | --- |
| `storage_encryption_key` | 丢失后数据库无法解密 | 不轮换；只备份 |
| `session_secret` | 所有 Authelia 会话失效 | 替换文件后重启 Authelia |
| `oidc_hmac_secret` | 已签发令牌失效 | 替换后重启，客户端重新登录 |
| `oidc_jwks.pem` | 旧 ID Token 无法用新公钥验证 | 先加入新 key 并保留旧 key，等旧令牌过期后再移除 |
| OIDC client secret | token 端点认证失败 | 同时更新 Authelia 哈希文件与 `.env`，重启 Authelia 和 blog |
| `reset_password_jwt_secret` | 未使用的密码重置链接失效 | 替换后重启 |

### 8.5 版本升级

固定 `authelia/authelia:4.39.28`，不要使用 `latest`。升级步骤：

1. 阅读目标版本的 release notes，重点看 OIDC、claims、issuer、cookie 和配置 schema 变化。
2. 备份数据库与 `authelia-runtime/data`。
3. 修改 compose 中的镜像 tag，执行 `docker compose --profile authelia pull` 和 `up -d`。
4. 重新执行第 2.9 节的 discovery 检查。
5. 完成一次完整的登录、回调、绑定校验和登出回归。

Authelia OIDC Provider 仍是 beta，小版本也可能改变行为；没有完成回归前不要在生产直接替换 tag。

## 9. 故障排查

### 9.1 discovery issuer 不一致

症状：登录页显示“身份提供方暂时不可用”或“身份提供方返回的凭据无效”，或 discovery 返回的 `issuer` 与 `OIDC_ISSUER_URL` 不同。应用日志只记录 `upstream_unavailable` / `invalid_id_token` 错误码，不打印 issuer 原文。

检查：

```bash
curl --cacert ./authelia-runtime/public/caddy-root.crt \
  https://auth.example.com:8443/.well-known/openid-configuration | jq -r .issuer
```

常见原因：

- Caddy 没有传 `X-Forwarded-Host`，Authelia 使用了容器内部的 `Host`；示例 Caddyfile 会显式传 `auth.example.com:8443`，若自行改写代理需确认该头。
- `X-Forwarded-Host` 丢失了 `:8443`，issuer 变成 `https://auth.example.com`。
- `OIDC_ISSUER_URL` 使用 `http`、缺少 `:8443`，或与代理实际 Host 不一致。
- `session.cookies[].authelia_url` 与 issuer 的主机/端口不一致，Authelia 无法匹配 cookie 配置。
- 修改配置后没有重启 Authelia。

Caddyfile 中的 `header_up X-Forwarded-Host {http.request.hostport}` 和 `header_up Host {http.request.hostport}` 就是为这两个值准备的。

### 9.2 X-Forwarded-Proto 错误

Authelia 只接受 `X-Forwarded-Proto: https` 推导 issuer。若代理发送 `http`，discovery 的 issuer 会变成 `http://...`，应用会拒绝。检查代理是否覆盖而不是透传客户端的 `X-Forwarded-Proto`，并确认 Caddy 的 `header_up X-Forwarded-Proto {http.request.scheme}` 生效。

### 9.3 回调地址不匹配

Authelia 的 `redirect_uris` 与应用 `OIDC_REDIRECT_URI` 必须逐字一致：

- scheme、主机、端口、路径、大小写都一致。
- 示例端口是 `:8443`，不是默认 443。
- 尾随斜杠必须与 IdP 注册值一致；示例不带尾随斜杠。
- 不要用 `localhost` 替代 `blog.example.com`，除非两边都改。

修改后重启 Authelia 和 blog，并重新发起登录；旧的 state 不能复用。

### 9.4 缺少 email claim

应用只读 ID Token，不调用 UserInfo。缺少 `email` 时登录会失败并返回明确错误。检查：

- client 的 `scopes` 包含 `email`，应用请求 `openid profile email`。
- `claims_policies.blog_admin.id_token` 包含 `email`。
- `users_database.yml` 中该用户有 `email`。
- Authelia 版本升级后 `claims_policy` 语义是否变化。

不要通过调用 UserInfo 或读取 access token 来绕过；其他 OIDC 提供方也必须在 ID Token 中包含 `email`。

### 9.5 证书与 CA 信任

症状：blog 日志出现 `[admin-oidc] login start failed upstream_unavailable`，或浏览器提示证书不受信任。Bun 的 TLS 错误详情不会写入该日志；需要结合 `ls`/`printenv` 和容器日志判断。

检查：

```bash
ls -l authelia-runtime/public/caddy-root.crt
docker compose exec blog printenv NODE_EXTRA_CA_CERTS
docker compose restart blog
```

`caddy-root.crt` 必须来自当前 `authelia-runtime/caddy/` 中的 Caddy 数据；删除 Caddy 数据目录后 CA 会变化，需要重新导出并重启 blog。浏览器侧单独信任同一个根证书。

### 9.6 Authelia 启动失败

查看日志：

```bash
docker compose --profile authelia logs authelia
```

常见原因：

- `authelia-runtime/data/secrets/` 下缺少文件，或路径与配置模板不一致。
- `users_database.yml` 仍是占位哈希，未替换为 argon2id 哈希。
- `oidc_client_secret_hash` 不是合法的 PBKDF2/argon2 摘要。
- `oidc_jwks.pem` 不是有效 RSA 私钥，或少于 2048 位。
- 配置模板中的 `{{ secret ... }}` 路径拼写错误；模板过滤器已由 compose 的 `X_AUTHELIA_CONFIG_FILTERS=template` 启用。

### 9.7 Caddy 返回 502

`502 Bad Gateway` 通常表示上游未就绪或服务名解析失败。确认 `authelia`、`blog` 在同一 compose 网络，端口分别是 `9091` 和 `25090`，并查看：

```bash
docker compose --profile authelia ps
docker compose --profile authelia logs authelia-proxy
docker compose --profile authelia logs authelia
```

### 9.8 Authelia OIDC beta 升级回归

每次升级固定版本后至少检查：

- discovery 的 `issuer` 与 `OIDC_ISSUER_URL` 一致。
- 授权码 + PKCE S256 能完成登录。
- ID Token 仍包含 `email`、`email_verified`、`preferred_username`、`name`。
- 回调地址仍精确匹配。
- 首次绑定、后续登录、绑定重置都可用。
- 登出只清应用会话，门户链接仍可用。

出现回归时回退到上一个固定 tag，并保留数据库备份；不要用 `latest` 作为临时修复。
