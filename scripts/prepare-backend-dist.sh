#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${BACKEND_DIST_DIR:-${ROOT_DIR}/backend-dist}"

rm -rf "${DIST_DIR}"
mkdir -p "${DIST_DIR}" "${DIST_DIR}/scripts"

copy_file() {
  local source="$1"
  local target_dir="$2"
  mkdir -p "${target_dir}"
  cp "${ROOT_DIR}/${source}" "${target_dir}/"
}

copy_tree() {
  local source="$1"
  local target="$2"
  rm -rf "${target}"
  mkdir -p "${target}"
  cp -R "${source}/." "${target}/"
}

copy_file "package.json" "${DIST_DIR}"
copy_file "bun.lock" "${DIST_DIR}"
copy_file "bunfig.toml" "${DIST_DIR}"
copy_file "tsconfig.json" "${DIST_DIR}"
copy_file "docker-entrypoint.sh" "${DIST_DIR}"
copy_file "scripts/start-gateway.ts" "${DIST_DIR}/scripts"
copy_file "scripts/start-console.ts" "${DIST_DIR}/scripts"
copy_file "scripts/migrate.ts" "${DIST_DIR}/scripts"
copy_file "scripts/migrate-assistant-discussions.ts" "${DIST_DIR}/scripts"
copy_file "scripts/content-cutover.ts" "${DIST_DIR}/scripts"
copy_file "scripts/content-repo-seed.ts" "${DIST_DIR}/scripts"
copy_file "scripts/content-files-gc.ts" "${DIST_DIR}/scripts"
copy_file "scripts/content-files-rebuild.ts" "${DIST_DIR}/scripts"
copy_file "scripts/content-files-migrate.ts" "${DIST_DIR}/scripts"
# ADR 0060 names this CLI as the operator entry for stored tags; the runtime bundle must
# carry it or the documented `bun scripts/backfill-content-tags.ts --apply` cannot run.
copy_file "scripts/backfill-content-tags.ts" "${DIST_DIR}/scripts"

copy_tree "${ROOT_DIR}/src" "${DIST_DIR}/src"
find "${DIST_DIR}/src" -type d -name "__tests__" -prune -exec rm -rf {} +
find "${DIST_DIR}/src" -type f \( -name "*.test.ts" -o -name "*.test.tsx" \) -delete
# Public font subsets are build inputs already emitted into the static artifacts.
rm -rf "${DIST_DIR}/src/generated/public-fonts"

copy_tree "${ROOT_DIR}/drizzle" "${DIST_DIR}/drizzle"
copy_tree "${ROOT_DIR}/public" "${DIST_DIR}/public"
copy_tree "${ROOT_DIR}/site/assets/brand/source" "${DIST_DIR}/site/assets/brand/source"
if [[ -f "${ROOT_DIR}/site/generated/playbook-edition.json" ]]; then
  copy_file "site/generated/playbook-edition.json" "${DIST_DIR}/site/generated"
fi

copy_file "scripts/search-index.ts" "${DIST_DIR}/scripts"
if [[ ! -f "${ROOT_DIR}/native/search/search.linux-x64.node" ]]; then
  echo "Missing embedded search module; run bun run search:native:build on linux/amd64 first." >&2
  exit 1
fi
copy_file "native/search/search.linux-x64.node" "${DIST_DIR}/native/search"

chmod +x "${DIST_DIR}/docker-entrypoint.sh"

echo "Prepared backend runtime bundle at ${DIST_DIR}"
