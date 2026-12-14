import { describe, expect, test } from "bun:test";
import { withoutDeploymentCredentials } from "../../src/lib/playbook/child-env";

describe("withoutDeploymentCredentials", () => {
  test("keeps public build inputs whose name contains TOKEN", () => {
    const env = withoutDeploymentCredentials(
      { PUBLIC_TOKEN_NE_METRICS_BASE_URL: "https://token-ne.ivanli.cc" },
      {}
    );
    expect(env.PUBLIC_TOKEN_NE_METRICS_BASE_URL).toBe("https://token-ne.ivanli.cc");
  });

  test("drops deployment credentials and their overrides", () => {
    const env = withoutDeploymentCredentials(
      {
        GH_TOKEN: "gh",
        EDGEONE_API_TOKEN: "edge",
        PLAYBOOK_SOURCE_TOKEN: "playbook",
        PUBLIC_SITE_URL: "https://ivanli.cc",
      },
      { EDGEONE_PROJECT_NAME: "ivanli" }
    );
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.EDGEONE_API_TOKEN).toBeUndefined();
    expect(env.PLAYBOOK_SOURCE_TOKEN).toBeUndefined();
    expect(env.EDGEONE_PROJECT_NAME).toBeUndefined();
    expect(env.PUBLIC_SITE_URL).toBe("https://ivanli.cc");
  });
});
