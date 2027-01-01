import { describe, expect, it } from "vite-plus/test";

import { orderEmptyQueueWork } from "./DeskEmptyQueue.tsx";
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
