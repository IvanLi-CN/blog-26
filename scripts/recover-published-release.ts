import { readFile } from "node:fs/promises";
import { z } from "zod";
import { bytesDigest, fileDigest } from "../src/lib/release/artifacts";
import { publicVersionSchema } from "../src/lib/release/deployment";
import { GitHubLedgerStore, GitHubRelease } from "../src/lib/release/github";
import { changeLedger, type ReleaseEntry, updateRelease } from "../src/lib/release/ledger";
import {
  assertProductionOwner,
  promoteLatest,
  registryDigest,
} from "../src/lib/release/publication";
import { readContract } from "../src/lib/release/source";
import { imageVersionTag, isPrerelease, releaseTag } from "../src/lib/release/version";

const contract = readContract();
const identity = process.env.RELEASE_ID || "";
const manifestPath = process.env.RELEASE_MANIFEST_PATH || "release-manifest.json";

if (!identity) throw new Error("RELEASE_ID is required");

const releaseSchema = z.object({
  id: z.number().int().positive(),
  tag_name: z.string(),
  target_commitish: z.string(),
  body: z.string().nullable(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  author: z.object({ login: z.string() }),
});
const assetSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  state: z.literal("uploaded"),
  digest: z.string().nullable(),
});

async function publishedProof(
  app: GitHubRelease,
  entry: ReleaseEntry,
  manifestDigest: string,
  staticArchivePath: string | undefined
): Promise<NonNullable<ReleaseEntry["publication"]>> {
  if (!entry.products || !entry.mergeSha) throw new Error("Frozen release products are missing");
  const tag = releaseTag(entry.version);
  const release = releaseSchema.parse(app.api(`${app.root}/releases/tags/${tag}`));
  const marker = `Release-Identity: ${entry.id}\nSource-SHA: ${entry.mergeSha}\nProducts-Manifest: ${entry.products.manifestDigest}`;
  if (
    release.tag_name !== tag ||
    release.target_commitish !== entry.mergeSha ||
    release.draft ||
    release.prerelease !== isPrerelease(entry.version) ||
    release.author.login !== `${app.botSlug}[bot]` ||
    !release.body?.includes(marker)
  )
    throw new Error("Published release does not match the frozen release identity");
  const assets = app
    .pages(`${app.root}/releases/${release.id}/assets?per_page=100`)
    .map((raw) => assetSchema.parse(raw));
  function asset(name: string) {
    const matches = assets.filter((item) => item.name === name);
    const match = matches[0];
    if (matches.length !== 1 || !match)
      throw new Error(`Published release asset ${name} is missing or duplicated`);
    return match;
  }
  const staticAsset = asset("frontend.tar.gz");
  const manifestAsset = asset("release-manifest.json");
  const staticDigest = `sha256:${entry.products.staticSha256}`;
  const observedStatic = staticAsset.digest
    ? staticAsset.digest
    : staticArchivePath
      ? `sha256:${await fileDigest(staticArchivePath)}`
      : undefined;
  if (observedStatic !== staticDigest)
    throw new Error("Published static asset does not match the frozen product");
  if (manifestAsset.digest && manifestAsset.digest !== manifestDigest)
    throw new Error("Published manifest asset does not match the release manifest");
  const imageDigest = registryDigest(
    `${contract.products.image.repository}:${imageVersionTag(entry.version)}`
  );
  if (imageDigest !== entry.products.imageDigest)
    throw new Error("Published image does not match the frozen product");
  return {
    releaseId: release.id,
    staticAssetId: staticAsset.id,
    manifestAssetId: manifestAsset.id,
    imageDigest: entry.products.imageDigest,
  };
}

const manifestBytes = await readFile(manifestPath);
const manifest = z
  .object({
    identity: z.string(),
    schemaVersion: z.number().int().positive(),
    productVersion: z.string(),
    sourceSha: z.string(),
    staticBuildVersion: z.string(),
    staticSha256: z.string(),
    imageBuildVersion: z.string(),
    imageDigest: z.string(),
    imageSha256: z.string(),
    playbookEdition: z.string(),
  })
  .strict()
  .parse(JSON.parse(manifestBytes.toString("utf8")));
const manifestDigest = `sha256:${bytesDigest(manifestBytes)}`;

const site = new URL(process.env.PUBLIC_SITE_URL || "https://ivanli.cc/");
const response = await fetch(new URL("version.json", site), {
  redirect: "error",
  cache: "no-store",
  signal: AbortSignal.timeout(30_000),
});
if (!response.ok) throw new Error("Published site version endpoint is unavailable");
const version = publicVersionSchema.parse(await response.json());
const pointerResponse = await fetch(new URL("_content/playbook/manifest.json", site), {
  redirect: "error",
  cache: "no-store",
  signal: AbortSignal.timeout(30_000),
});
if (!pointerResponse.ok) throw new Error("Published Playbook pointer is unavailable");
const pointer = z
  .object({ editionDigest: z.string(), rendererCommit: z.string() })
  .parse(await pointerResponse.json());

const app = new GitHubRelease(contract, "github-actions");
const store = new GitHubLedgerStore(app);
const current = await store.read();
let entry = current.ledger.entries.find((item) => item.id === identity);
if (!entry?.products || !["frozen", "published", "deployed"].includes(entry.stage))
  throw new Error("Published release identity is not recoverable");
const publication =
  entry.stage === "frozen"
    ? await publishedProof(app, entry, manifestDigest, process.env.RELEASE_STATIC_ARCHIVE_PATH)
    : entry.publication;
if (!publication) throw new Error("Published release identity is not recoverable");
if (
  manifest.identity !== entry.id ||
  manifest.productVersion !== entry.version ||
  manifest.sourceSha !== entry.mergeSha ||
  manifest.staticSha256 !== entry.products.staticSha256 ||
  manifest.imageDigest !== entry.products.imageDigest ||
  version.productVersion !== entry.version ||
  version.sourceSha !== entry.mergeSha ||
  pointer.editionDigest !== manifest.playbookEdition ||
  pointer.rendererCommit !== entry.mergeSha
)
  throw new Error("Published site does not match the frozen release identity");

if (entry.stage === "frozen") {
  await changeLedger(store, (ledger) => ({
    ledger: updateRelease(ledger, identity, {
      publication,
      stage: "published",
      failure: undefined,
    }),
    result: null,
  }));
  entry = (await store.read()).ledger.entries.find((item) => item.id === identity);
  if (entry?.stage !== "published" || !entry.products || !entry.publication || !entry.mergeSha)
    throw new Error("Published release identity is not recoverable");
}

const deployment = {
  url: site.toString(),
  productVersion: entry.version,
  sourceSha: entry.mergeSha,
  staticSha256: entry.products.staticSha256,
};
await changeLedger(store, (ledger) => ({
  ledger: updateRelease(ledger, identity, {
    deployment,
    stage: "deployed",
    failure: undefined,
  }),
  result: null,
}));

const deployed = (await store.read()).ledger.entries.find((item) => item.id === identity);
if (!deployed) throw new Error("Recovered deployment ledger entry is missing");
await assertProductionOwner(app, (await store.read()).ledger, deployed);
await promoteLatest(app, deployed);
await changeLedger(store, (ledger) => ({
  ledger: updateRelease(ledger, identity, {
    latestVerified: true,
    stage: "complete",
    failure: undefined,
  }),
  result: null,
}));

console.log(`Completed recovery for v${entry.version}`);
