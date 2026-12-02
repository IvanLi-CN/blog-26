import { describe, expect, test } from "bun:test";
import { matchCommand } from "./match";

describe("matchCommand", () => {
  test("key beats Chinese and English matches", () => {
    const match = matchCommand(
      {
        key: ["open-admin"],
        zh: { primary: ["进入管理后台"] },
        en: { primary: ["admin"] },
      },
      "admin"
    );

    expect(match?.tier).toBe("key");
    expect(match?.level).toBe("tokenExact");
  });

  test("Chinese beats English when neither field is a key", () => {
    const match = matchCommand(
      {
        zh: { primary: ["进入管理后台"] },
        en: { primary: ["admin dashboard"] },
      },
      "进入管理后台"
    );

    expect(match?.tier).toBe("zh");
    expect(match?.level).toBe("exact");
  });

  test("stronger match levels win inside a tier", () => {
    const match = matchCommand(
      {
        zh: {
          primary: ["进入管理后台"],
          secondary: ["管理后台入口"],
        },
      },
      "进入管理"
    );

    expect(match?.level).toBe("prefix");
    expect(match?.strong).toBe(true);
  });

  test("matches Chinese word-order variants through bigram coverage", () => {
    const match = matchCommand({ zh: { primary: ["进入管理后台"] } }, "进入后台管理");

    expect(match?.level).toBe("bigram");
    expect(match?.strong).toBe(true);
  });

  test("restricts English subsequence to high coverage and short gaps", () => {
    expect(matchCommand({ en: { primary: ["admin"] } }, "admn")?.level).toBe("subsequence");
    expect(matchCommand({ en: { primary: ["dashboard"] } }, "dashbrd")).toBeNull();
  });

  test("does not use fuzzy matching on keys", () => {
    expect(matchCommand({ key: ["open-admin"] }, "admn")).toBeNull();
  });

  test("normalizes full-width characters and case", () => {
    const match = matchCommand({ en: { primary: ["Admin Dashboard"] } }, "ＡＤＭＩＮ");

    expect(match?.level).toBe("prefix");
  });
});
