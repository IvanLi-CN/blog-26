# Style Playbook publishing

The dynamic console reads the Style Playbook source library at a resolved commit and generates its own public projection. It no longer reads `public/playbook/*.json` at runtime. The static site is deprecated but still built and released from its upstream public export; its Release bundle remains a historical publication boundary and is not a dynamic input.

## Activation

Store the server-only GitHub read credential as `STYLE_PLAYBOOK_GITHUB_TOKEN`, scoped to `Contents: read` on `IvanLi-CN/style-playbook-skills`. Store the write credential as `STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN`, scoped to `Contents: write` on the same repository. Missing write credential keeps the source readable but disables publish. `STYLE_PLAYBOOK_GITHUB_REPOSITORY` defaults to `IvanLi-CN/style-playbook-skills`; `STYLE_PLAYBOOK_GITHUB_REF` defaults to `main` and must be a branch when writes are enabled. The static site's Playbook edition is still frozen by the product release workflow using `PLAYBOOK_SOURCE_TOKEN`; keep that secret provisioned until the static pipeline is removed.

The console reads `skills/style-playbook/references/topics/`, `references/projects/`, `references/data/projects/` and `skills/policies/` at one resolved commit. It does not read `public/playbook/*`, a static-site pointer, or Release assets. The first successful check adopts a source snapshot when no valid current version exists; there is no public-export or image seed fallback. Later checks preserve current on failure.

## Sync, publish and retry

Checks run at startup, every 300 seconds by default, and on administrator request. A source revision is the resolved commit; the projection identity is the hash of the generated public projection. A same-projection commit updates provenance without rebuilding content; a changed projection requires full validation and an atomic switch of content and lexical search, followed by asynchronous RAG preparation.

Drafts are administrator-only. Publishing validates the source snapshot, then commits the selected batch of one or more objects and their resources directly to `STYLE_PLAYBOOK_GITHUB_REF` through the Git Data API; no PR is created. Every object in the batch shares one commit and one batch ID; any validation or baseline failure rejects the whole batch. `move` updates all referenced files for one object in that commit. Ref updates use `force:false`; a moved ref returns a conflict and preserves the drafts. Source read or validation failure preserves current.

## Explicit rollback

Change `STYLE_PLAYBOOK_GITHUB_REF` to an explicit tag or commit, then run the normal administrator check and verify the resolved source revision and adopted Playbook version. Ordinary checks never select an older database version. While the ref is a tag or commit the source is read-only and publish is disabled; restore a branch ref to publish again, after which a later check may move forward.

## Console and local validation

The console persists current and previous Playbook versions. Public requests read the adopted version and never call GitHub. Missing credentials, source read failure, or an invalid candidate leaves current readable; no valid current leaves the Playbook surface unavailable rather than returning an empty success.

For an offline fixture build, run `bun tests/lib/playbook-fixture.ts`, set `PLAYBOOK_BUNDLE_DIR` to that output, set `DB_PATH` and `LOCAL_CONTENT_BASE_PATH` to controlled local data, and run `bun run site:build`. `bun scripts/verify-playbook-artifact.ts` checks page/data/resource identity. Console and static builds can be checked together with `bun tests/lib/playbook-build-smoke.ts` after both artifacts are built. Heavy builds/regression/E2E work runs on codex-testbox under the repository's shared-testbox policy.

## Content and RAG recovery

After applying forward migration 0015, console reconstructs current/previous versions and durable unfinished jobs before starting polling. Content adoption does not wait for embedding, and startup repair uses only adopted public versions and current public blog content. Do not delete old vector rows or infer orphan ownership from slugs. Earlier sync counts and adoption timestamps are unknown unless an atomic task checkpoint exists.

The admin status endpoint separates collection totals from public RAG content/chunk coverage. For retained production vectors without configuration provenance, expect outdated targets; an empty Playbook projection still has an expected unindexed total. This code upgrade does not prove production data has been repaired. Read the actual status first, then explicitly authorize a production `repair` task for blog, Playbook or both. Repair preserves valid chunks and old compatible storage, returns durable task IDs and can be cancelled per task. A rebuild is a separate explicit operation covering every selected target.

Validate recovery by comparing the same scope/version/configuration identity before and after repair. Content and chunk totals must each equal indexed + unindexed + outdated + failed; complete parents require all expected chunks. Check durable task progress and controlled errors, then confirm modern RAG no longer reports that source as incomplete. Provider failure preserves adopted keyword content. Cancellation preserves successful chunks, and explicit retry or a changed target is required for cancelled manifests. No status GET or ordinary search starts this work. Deployment, production repair and TLS investigation require their own operation scope.
