import { expect, test } from "bun:test";

type Step = { name?: string; run?: string; env?: Record<string, string> };
type Job = {
  name?: string;
  needs?: string[];
  steps: Step[];
  strategy?: { matrix?: { viewport?: string[] } };
};

const workflow = Bun.YAML.parse(await Bun.file(".github/workflows/e2e.yml").text()) as {
  jobs: Record<string, Job>;
};

test("Web Demo viewport shards stay behind the required status context", () => {
  const gate = workflow.jobs["web-demo"];
  expect(gate?.name).toBe("Playwright E2E (web-demo)");
  expect(gate.needs).toEqual(["web-demo-viewports"]);

  const shards = workflow.jobs["web-demo-viewports"];
  expect(shards?.strategy?.matrix?.viewport).toEqual(["desktop", "mobile"]);
  const runStep = shards.steps.find((step) => step.env?.WEB_DEMO_VIEWPORT);
  expect(runStep?.env?.WEB_DEMO_VIEWPORT).toContain("matrix.viewport");
  expect(runStep?.env?.WEB_DEMO_TEST_REPORT).toMatch(/^test-results\/web-demo-.+\.json$/);
  expect(runStep?.env?.WEB_DEMO_TEST_REPORT).toContain("matrix.viewport");
  expect(runStep?.run).toBe("bunx playwright test --config tests/e2e/web-demo/ci.config.ts");
});
