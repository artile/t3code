import { describe, expect, it } from "vite-plus/test";

import { applyDeskSlashSelection, resolveDeskSlashMenu } from "./slashSkills.ts";
import type { DeskSlashCatalog } from "./types.ts";

const CATALOG: DeskSlashCatalog = {
  slashCommands: [
    { name: "ff", description: "Full-force ship", hint: "[task]" },
    { name: "no-mistakes", description: "Validate and ship safely" },
    { name: "grill-me", description: "Stress-test a plan" },
  ],
  skills: [
    {
      name: "grill-me",
      displayName: "Grill Me",
      description: "Duplicate skill shadowed by slash command at start",
      scope: "user",
    },
    {
      name: "tdd",
      displayName: "Test-Driven Development",
      shortDescription: "Red-green-refactor loop",
      scope: "project",
    },
    {
      name: "deep-research",
      displayName: "Deep Research",
      description: "Parallel multi-source investigation",
      scope: "user",
    },
  ],
};

describe("slashSkills", () => {
  it("shows slash commands and deduplicated skills for `/` at prompt start", () => {
    const state = resolveDeskSlashMenu("/", 1, CATALOG);
    expect(state).not.toBeNull();
    expect(state!.items.map((item) => `${item.type}:${item.name}`)).toEqual([
      "slash-command:ff",
      "slash-command:no-mistakes",
      "slash-command:grill-me",
      "skill:tdd",
      "skill:deep-research",
    ]);
  });

  it("shows only skills for `/` mid-message and allows shadowed skill names", () => {
    const text = "run /gr";
    const state = resolveDeskSlashMenu(text, text.length, CATALOG);
    expect(state).not.toBeNull();
    expect(state!.items.every((item) => item.type === "skill")).toBe(true);
    expect(state!.items[0]).toMatchObject({ type: "skill", name: "grill-me" });

    const slashOnly = resolveDeskSlashMenu("run /ff", 7, CATALOG);
    expect(slashOnly?.items).toEqual([]);
  });

  it("shows ranked skills for `$` trigger anywhere in the message", () => {
    const text = "use $td";
    const state = resolveDeskSlashMenu(text, text.length, CATALOG);
    expect(state).not.toBeNull();
    expect(state!.items[0]).toMatchObject({
      type: "skill",
      name: "tdd",
      insertText: "$tdd ",
    });
  });

  it("ranks exact and prefix matches above description matches", () => {
    const state = resolveDeskSlashMenu("/ff", 3, CATALOG);
    expect(state?.items[0]?.name).toBe("ff");

    const byDesc = resolveDeskSlashMenu("/multi-source", 13, CATALOG);
    expect(byDesc?.items[0]?.name).toBe("deep-research");
  });

  it("ignores currency amounts like $50 and file paths like /src/app", () => {
    expect(resolveDeskSlashMenu("cost is $50", 11, CATALOG)).toBeNull();
    expect(resolveDeskSlashMenu("/src/app", 8, CATALOG)).toBeNull();
  });

  it("replaces trigger range cleanly without doubling trailing spaces", () => {
    const text = "please /td now";
    const state = resolveDeskSlashMenu(text, 10, CATALOG)!;
    const picked = state.items[0]!;
    expect(picked.insertText).toBe("$tdd ");

    const applied = applyDeskSlashSelection(text, state.trigger, picked);
    expect(applied.text).toBe("please $tdd now");
    expect(applied.cursor).toBe("please $tdd ".length);

    const atEnd = applyDeskSlashSelection(
      "/ff",
      { rangeStart: 0, rangeEnd: 3 },
      {
        insertText: "/ff ",
      },
    );
    expect(atEnd).toEqual({ text: "/ff ", cursor: 4 });
  });
});
