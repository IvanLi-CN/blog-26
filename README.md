<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./site/assets/brand/source/ivan-blog-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./site/assets/brand/source/ivan-blog-wordmark-light.svg" />
    <img src="./site/assets/brand/source/ivan-blog-wordmark-light.svg" width="500" alt="Ivan's Blog wordmark" />
  </picture>
</p>

<p align="center">
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/IvanLi-CN/blog-26/releases"><img src="https://img.shields.io/github/v/release/IvanLi-CN/blog-26?display_name=tag&label=release&style=flat-square" alt="Latest release" /></a>
  <a href="https://github.com/IvanLi-CN/blog-26/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/IvanLi-CN/blog-26/ci.yml?branch=main&label=ci&style=flat-square" alt="CI status on main" /></a>
  <a href="https://github.com/IvanLi-CN/blog-26/actions/workflows/e2e.yml"><img src="https://img.shields.io/github/actions/workflow/status/IvanLi-CN/blog-26/e2e.yml?branch=main&label=e2e&style=flat-square" alt="E2E status on main" /></a>
  <a href="https://github.com/IvanLi-CN/blog-26/blob/main/docs/specs/remote-mcp/SPEC.md"><img src="https://img.shields.io/badge/AI%20Agents-MCP-0f766e?style=flat-square" alt="AI Agents via remote MCP" /></a>
  <a href="https://github.com/IvanLi-CN/blog-26/blob/main/docs/specs/search-relevance/SPEC.md"><img src="https://img.shields.io/badge/AI%20Search-RAG%20%2B%20rewrite-0f766e?style=flat-square" alt="AI-assisted search with RAG and query rewrite" /></a>
  <a href="https://github.com/IvanLi-CN/blog-26/blob/main/package.json"><img src="https://img.shields.io/badge/Bun-%5E1.0.0-f9f1e1?logo=bun&logoColor=000000&style=flat-square" alt="Bun runtime requirement" /></a>
  <a href="https://github.com/IvanLi-CN/blog-26/blob/main/Dockerfile"><img src="https://img.shields.io/badge/Docker-image-2496ED?logo=docker&logoColor=white&style=flat-square" alt="Docker image build" /></a>
</p>

# Ivan's Blog

Ivan's Blog is a personal knowledge base shared by humans and authorized AI Agents. It keeps notes, source material, project experience, and reusable rules available across reading, writing, and real work; the blog is one selective publishing surface, not the whole product.

The knowledge owner controls what is kept, who can access it, and what can be published. Human interfaces and Agent tools work from the same knowledge with different interaction models and permissions. The current implementation is `active / partial`.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./site/assets/projects/social-source/blog-26-en-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./site/assets/projects/social-source/blog-26-en-light.png" />
    <img src="./site/assets/projects/social-source/blog-26-en-light.png" width="100%" alt="Ivan's Blog shared knowledge base for humans and AI Agents" />
  </picture>
</p>

## What it does

- **Capture and organize:** maintain Posts, Memos, Projects, Tags, source material, and reusable Playbook rules in the local Markdown content root.
- **Search and cite:** combine keyword, full-text, and available AI retrieval while retaining visibility, source, and fallback boundaries.
- **Publish selectively:** expose chosen Posts, Memos, projects, Playbook entries, and RSS content; private records remain private unless the owner publishes them.
- **Connect authorized Agents:** use the remote MCP surface to read, search, create, and update content within an Agent's granted scope.
- **Process source material:** save authored Memo input first, then run summary and translation asynchronously while retaining the original source and prior successful version.
- **Manage the system:** use the admin console for editing, preview, comments, scheduled tasks, access tokens, AI configuration, and content synchronization.

## How the knowledge base works

1. A person records a note, source, project decision, or reusable rule.
2. An authorized Agent retrieves the relevant record, cites its basis, and applies it to a task.
3. A new understanding or correction can return as a distinguishable Agent contribution for the owner to review and maintain.
4. The owner decides whether the maintained record stays private or becomes a public Post, Memo, project, or Playbook entry.

Shared knowledge is not automatically public. Reading, writing, Agent access, and publication are separate decisions.

## Quick Start

Requirements: Bun `^1.0.0` and Node.js 22.12 or newer for the Astro CLI.

### Deterministic Web Demo

The Web Demo uses shipped application routes, fixtures, mock APIs, and in-memory state. It needs no login, model call, live gateway, or external content source, and its mutations cannot write to a real service.

```bash
bun run setup
bun run web-demo:build
bun run web-demo:preview
```

The public Demo starts at `/memos/`; the admin Demo starts at `/admin/dashboard`. The shared Inspector exposes scene, persona, network, data, simulated actions, share state, and recent in-memory mutations.

The public Demo is a pure static artifact: no server runtime and no backend API. The build prerenders every route, packages public media into `_content/assets/*`, and fails if the artifact regains a `server/` entry, a backend media reference, or a placeholder metrics host.

### Deploy the public Demo

```bash
bun run web-demo:build
bun run web-demo:edgeone:package
(cd edgeone-web-demo-dist && zip -qry ../edgeone-web-demo.zip .)
npx edgeone@1.6.34 makers deploy edgeone-web-demo.zip -n blog-demo -e production
```

`web-demo:edgeone:package` stages the site, mounts the Admin SPA under `/admin/`, and writes the cache rules. It intentionally excludes `edge-functions/`: the Demo has no backend to proxy to, so no `/api/*` request can reach one. The live deployment is `https://blog-demo.ivanli.cc`.

Deploy the ZIP, not the directory: the routing files the package writes live in dot paths (`.edgeone/`, `.edgeone-assets-config.json`), and uploading a directory drops them, which silently reverts the Demo to a soft `200` fallback. Always verify the fallback against the live deployment rather than the local `generate-routes` output.

Direct upload never runs the platform build, so EdgeOne picks the fallback itself, and its SPA detector reads this artifact as an SPA: the Admin shell is the only HTML that references scripts, which makes every unmatched path answer `index.html` with a `200` and bypasses `404.html`. The package therefore writes `.edgeone-assets-config.json` with `needsFallback: false` — an explicit boolean overrides the detector — plus `.edgeone/routes.json`, which keeps the `/admin/*` shell rewrite and ends unmatched paths on `404.html` with `status: 404`.

### Local development

```bash
bun run setup
bun run dev-sync:trigger
bun run dev
```

`bun run setup` installs checkout hooks, creates the local environment entry point when missing, leases worktree-local ports, and prepares development data. The application reads only the configured local filesystem content root; no remote content-source service is required or started.

## Deployment

The repository ships separate public site, admin SPA, Bun gateway, and full-feature Docker surfaces. Local Markdown is the authoritative content source; SQLite and generated search indexes are derived projections.

Memo clipping saves authored content before asynchronous summary and translation. Administrative search repair and rebuild requests return `202 Accepted` after a durable task is recorded; task and status endpoints expose progress, cancellation, and failure, and retry never publishes a Memo automatically.

Product releases use [Manual Product Release](./docs/runbooks/manual-version-release.md). One release identity covers the static frontend and full-feature Docker image, prepared through a protected `VERSION`-only PR and published as a GitHub Release and GHCR image.

Administrator OIDC login and the optional Authelia Compose example are specified in [Admin OIDC login design](./docs/oidc-admin-login-design.md).
The runnable example and production deltas are documented in [Admin OIDC login with Authelia](./docs/runbooks/oidc-authelia-deployment.md).

## Repository layout

- `site/`: Astro public site and public install surface.
- `apps/admin/`: Vite/React administration SPA.
- `src/server/`: Bun gateway, HTTP API, tRPC, MCP, and content services.
- `src/lib/`: shared models, search, Playbook, version, and runtime libraries.
- `drizzle/`: SQLite migrations and database configuration.
- `site/assets/brand/source/ivan-blog-mark.svg`: canonical public brand mark; install-specific PWA variants are derived separately.
- `site/assets/brand/source/ivan-blog-wordmark-{light,dark}.svg`: complete README wordmark variants selected by theme.
- `tests/`: unit, integration, E2E, and reusable component interaction coverage.
- `docs/`: product specs, implementation records, ADRs, contracts, and runbooks.

## Local verification

```bash
bun run check
bun run test
bun run test:e2e
bun run test:storybook-boundary
```

Page-level evidence uses the official Web Demo routes. Storybook is reserved for reusable components and focused interaction coverage; [quality gates](./.github/quality-gates.json) define the required CI and release checks.

## More docs

- [Product vision and goals](./PRODUCT.md): product purpose, users, goals, shared-knowledge constraints, and non-goals.
- [Product requirements (PRD)](./docs/PRD.md): the full capability inventory, roles, new tool-layer and command-box scope, non-goals, and success criteria.
- [Context](./CONTEXT.md) and [Glossary](./GLOSSARY.md): stable domain language and public-runtime terminology.
- [Specs index](./docs/specs/README.md): spec hierarchy and the roles of `SPEC.md`, `IMPLEMENTATION.md`, and `HISTORY.md`.
- [Internal tool layer Spec](./docs/specs/internal-tool-layer/SPEC.md): shared tool catalog, capability scopes, content lifecycle, approval, audit, MCP, and the public command box.
- [Remote MCP Spec](./docs/specs/remote-mcp/SPEC.md): Agent tools, authentication, and content-operation boundaries; the tool contract is being replaced by the internal tool layer.
- [Search Spec](./docs/specs/search-relevance/SPEC.md) and [implementation](./docs/specs/search-relevance/IMPLEMENTATION.md): search modes, fallback, visibility, and coverage.
- [Memo clipping Spec](./docs/specs/memo-clipping/SPEC.md) and [implementation](./docs/specs/memo-clipping/IMPLEMENTATION.md): source capture, summary, translation, discussion, and publication boundaries.
- [Content sync HTTP contract](./docs/specs/style-playbook-integration/contracts/content-sync-status.md): asynchronous indexing tasks, progress, cancellation, and terminal states.
- [Style Playbook integration](./docs/specs/style-playbook-integration/SPEC.md): public Playbook snapshots, versions, synchronization, and search boundaries.
- [Architecture decisions](./docs/adr/): durable technical decisions and trade-offs.
- [Runbooks](./docs/runbooks/): release, deployment, synchronization, and recovery procedures.
- [Release contract](./.github/release-contract.json) and [quality gates](./.github/quality-gates.json): release identity, required checks, and branch policy.

## License

[MIT License](./LICENSE)

### Assistant web search

Assistant conversations use Pi Harness with the site's configured chat model. General conversations can answer general knowledge, retrieve authorized site content, and search the web through Tavily Hikari; article conversations keep their article-only scope. Application SQLite remains the source of truth for private conversations and generation jobs.

Set these server-only environment variables on the Console runtime (and pass them through the deployment environment):

| Variable | Default | Purpose |
| --- | --- | --- |
| `TAVILY_BASE_URL` | `https://tavily.ivanli.cc/api/tavily` | Hikari HTTP API base, without `/search` |
| `TAVILY_API_KEY` | unset | Hikari bearer token (`th-…`); never expose through public build variables |
| `ASSISTANT_MAX_WEB_SEARCHES` | `12` | Search calls per turn; increase for deeper research |
| `TAVILY_TIMEOUT_MS` | `20000` | Timeout per search request |

Without a search token, general answers remain available and the assistant is told that web search is unavailable. Search failures are returned to the model so it can explain limitations and answer reliable parts. The overall generation deadline is ten minutes; users can stop generation. Model calls and web searches are metered separately. Admin web searches and turns with restored conversation history use only the current user question to keep private site retrieval and conversation history out of external queries.
