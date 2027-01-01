import { describe, expect, it } from "vite-plus/test";

import { orderEmptyQueueWork, resolveEmptyQueueRowSubtitle } from "./DeskEmptyQueue.tsx";
import type { DeskWork } from "./types.ts";

function makeWork(key: string, state: DeskWork["state"]): DeskWork {
  return {
    key,
    environmentId: "env-1",
    threadId: key,
    environmentLabel: "Mac",
    label: "Project",
    text: null,
    since: "2027-01-01T12:00:00.000Z",
    state,
  };
}

describe("orderEmptyQueueWork", () => {
  it("keeps running Autobots ahead of waiting ones and omits later items", () => {
    const ordered = orderEmptyQueueWork([
      makeWork("w-later", "later"),
      makeWork("w-wait-1", "waiting"),
      makeWork("w-run-1", "running"),
      makeWork("w-wait-2", "waiting"),
      makeWork("w-run-2", "running"),
    ]);

    expect(ordered.map((item) => item.key)).toEqual(["w-run-1", "w-run-2", "w-wait-1", "w-wait-2"]);
  });
});

describe("resolveEmptyQueueRowSubtitle", () => {
  it("omits duplicate subtitle when label matches the thread title", () => {
    expect(resolveEmptyQueueRowSubtitle("Optimus", ["Optimus"])).toBeNull();
    expect(
      resolveEmptyQueueRowSubtitle("Optimus Desk PWA: більший full-screen", [
        "  optimus desk pwa:   більший full-screen ",
      ]),
    ).toBeNull();
  });

  it("keeps distinct role or project metadata", () => {
    expect(resolveEmptyQueueRowSubtitle("MR-3498: fallback onNoAnswer", ["MyRemotely"])).toBe(
      "MyRemotely",
    );
  });

  it("falls back to the next distinct candidate for paused cards", () => {
    expect(
      resolveEmptyQueueRowSubtitle("MR-2160 Оплата підписки", [
        "MR-2160 Оплата підписки",
        "MyRemotely",
      ]),
    ).toBe("MyRemotely");
    expect(
      resolveEmptyQueueRowSubtitle("Злити оплату підписки?", [
        "MR-2160 Оплата підписки",
        "MyRemotely",
      ]),
    ).toBe("MR-2160 Оплата підписки");
    expect(resolveEmptyQueueRowSubtitle("Optimus", ["Optimus", "Optimus"])).toBeNull();
  });
});
