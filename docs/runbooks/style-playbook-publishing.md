# Style Playbook publishing

The static blog site may read stable, validated Release assets from the private `IvanLi-CN/style-playbook-skills` repository and publish them independently; it is deprecated but still built and released. The dynamic console reads the Style Playbook source library at one resolved commit, projects its own public and administrator read models, and persists current/previous complete versions in the database. In source mode it does not read the static site, its pointer, its Release assets, or `public/playbook/*.json`. The Blog export path does not rewrite or sanitize shared Playbook prose. Visitors never receive source credentials, and dynamic source credentials remain server-only.

## Activation

Store the server-only GitHub read credential as `STYLE_PLAYBOOK_GITHUB_TOKEN`, scoped to `Contents: read` on `IvanLi-CN/style-playbook-skills`. Store the write credential as `STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN`, scoped to `Contents: write` on the same repository. Missing write credential keeps the source readable but disables publish. `STYLE_PLAYBOOK_GITHUB_REPOSITORY` defaults to `IvanLi-CN/style-playbook-skills`; `STYLE_PLAYBOOK_GITHUB_REF` defaults to `main` and must be a branch when writes are enabled. The static site's Playbook edition is still frozen by the product release workflow using `PLAYBOOK_SOURCE_TOKEN`; keep that secret provisioned until the static pipeline is removed.

Use a stable upstream Release with both public assets and an archive matching [the public package contract](../specs/style-playbook-integration/contracts/public-package.md) only for the independent static site. The dynamic console does not require a Release ID or public pointer; it resolves the configured branch, tag or commit, reads `skills/style-playbook/references/topics/`, `references/projects/`, `references/data/projects/` and `skills/policies/` at one commit, and validates the derived candidate. The first successful check adopts a source version when no valid current version exists; production does not fall back to the public export or a seed, and later checks preserve current on failure.

## Source mode and migration

`STYLE_PLAYBOOK_SOURCE_MODE` selects the dynamic read path. `source` is the default: the runtime reads the source library and adopts a version containing the full source snapshot, the public projection and the administrator projection. `legacy` is a temporary migration switch that keeps reading the fixed `public/playbook/{catalog,search-documents}.json` export; it is not a second long-term content source. Use `legacy` only while an installation finishes migration, then unset it. Explicit `PLAYBOOK_SEED_PATH` input remains a test/development fixture, not a production fallback.

Existing public-export current versions remain readable until the first source adoption. That adoption keeps the old version as `previous`; an adoption with the same public projection but a changed source snapshot (for example a private-only change) advances the version while keeping the public projection hash stable. Owners can roll back by restoring the configured ref and allowing a normal check; ordinary checks never select an older database version automatically.

## Sync, publish and retry

Checks run at startup, every 300 seconds by default, and on administrator request. A source revision is the resolved commit; the projection identity is the hash of the generated public projection. A same-projection commit updates provenance without rebuilding content; a changed projection requires full validation and an atomic switch of content and lexical search, followed by asynchronous RAG preparation.

Drafts are administrator-only. Publishing validates the source snapshot, then commits the selected batch of one or more objects and their resources directly to `STYLE_PLAYBOOK_GITHUB_REF` through the Git Data API; no PR is created. Every object in the batch shares one commit and one batch ID; any validation or baseline failure rejects the whole batch. `move` updates all referenced files for one object in that commit. Ref updates use `force:false`; a moved ref returns a conflict and preserves the drafts. Source read or validation failure preserves current.

The static site's Playbook edition is rebuilt only when a product release is prepared. The dynamic service resolves `STYLE_PLAYBOOK_GITHUB_REF`, reads one source-library commit, derives the public projection, and compares the resolved commit SHA, full source identity and public projection hash with the adopted database version. A same-content new commit updates provenance without rebuilding content or indexes; a changed public projection requires full validation and atomic content/keyword adoption, followed by asynchronous RAG preparation. GitHub request failures are `failed`; malformed or incomplete candidates are `invalid`; missing credentials are `unconfigured`.

Static publication continues to use its own production lock and package checks. Dynamic checks use one active task per source with an owner token, lease, bounded transient retries and durable outcomes; a late task cannot overwrite a newer adoption. A failed dynamic check leaves current readable and does not alter static deployment.

## Explicit rollback

Change `STYLE_PLAYBOOK_GITHUB_REF` to an explicit tag or commit, then run the normal administrator check and verify the resolved source revision and adopted Playbook version. Ordinary checks never select an older database version. While the ref is a tag or commit the source is read-only and publish is disabled; restore a branch ref to publish again, after which a later check may move forward.

## Console and local validation

The dynamic contract persists current and previous complete versions in the database. It starts a check immediately, polls every 300 seconds by default, and exposes manual checks only to administrators. No page request fetches GitHub. A missing token, incompatible source candidate or failed request preserves current; no valid current version affects only the Playbook surface. The static supplement receiver and any file cache used by the static publication path remain separate from dynamic source adoption.

For an offline fixture build, run `bun tests/lib/playbook-fixture.ts`, set `PLAYBOOK_BUNDLE_DIR` to that output, set `DB_PATH` and `LOCAL_CONTENT_BASE_PATH` to controlled local data, and run `bun run site:build`. `bun scripts/verify-playbook-artifact.ts` checks page/data/resource identity. Console and static builds can be checked together with `bun tests/lib/playbook-build-smoke.ts` after both artifacts are built. Heavy builds/regression/E2E work runs on codex-testbox under the repository's shared-testbox policy.

## Content and RAG recovery

After applying forward migration 0015, console reconstructs current/previous versions and durable unfinished jobs before starting polling. Content adoption does not wait for embedding, and startup repair uses only adopted public versions and current public blog content. Do not delete old vector rows or infer orphan ownership from slugs. Earlier sync counts and adoption timestamps are unknown unless an atomic task checkpoint exists.

The admin status endpoint separates collection totals from public RAG content/chunk coverage. For retained production vectors without configuration provenance, expect outdated targets; an empty Playbook projection still has an expected unindexed total. This code upgrade does not prove production data has been repaired. Read the actual status first, then explicitly authorize a production `repair` task for blog, Playbook or both. Repair preserves valid chunks and old compatible storage, returns durable task IDs and can be cancelled per task. A rebuild is a separate explicit operation covering every selected target.

Validate recovery by comparing the same scope/version/configuration identity before and after repair. Content and chunk totals must each equal indexed + unindexed + outdated + failed; complete parents require all expected chunks. Check durable task progress and controlled errors, then confirm modern RAG no longer reports that source as incomplete. Provider failure preserves adopted keyword content. Cancellation preserves successful chunks, and explicit retry or a changed target is required for cancelled manifests. No status GET or ordinary search starts this work. Deployment, production repair and TLS investigation require their own operation scope.
