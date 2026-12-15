import { describe, expect, it } from "vite-plus/test";

import { cosmosTree, hqApiOrigin, hqSessionsSource, parseSessionsSnapshot } from "./cosmosSessions";
import { sessionsReadMessage } from "./sparkSignature";

const session = {
  t3ThreadId: "t-1",
  role: "coop@vhr",
  organization: "myremotely",
  project: "vhr",
  runs: [{ id: "r-1", status: "waiting", startedAt: "2026-12-15T10:00:00Z" }],
  waitingFor: "a reply from Iryna",
};
const snapshot = {
  roles: [{ address: "coop@vhr", organization: "myremotely", project: "vhr" }],
  projects: [{ slug: "vhr", organization: "myremotely", client: "VHR" }],
  sessions: [session],
};

describe("parseSessionsSnapshot", () => {
  it("reads HQ's sessions and refuses anything else", () => {
    expect(parseSessionsSnapshot(snapshot)?.sessions[0]?.waitingFor).toBe("a reply from Iryna");
    expect(parseSessionsSnapshot({ sessions: [] })).toBeNull();
    expect(parseSessionsSnapshot(null)).toBeNull();
  });
});

describe("hqApiOrigin", () => {
  it("is the origin of the console's hq_url", () => {
    expect(hqApiOrigin("https://cosmos.warmdevs.com/hq")).toBe("https://cosmos.warmdevs.com");
    expect(hqApiOrigin("not a url")).toBeNull();
  });
});

describe("cosmosTree", () => {
  const parsed = parseSessionsSnapshot(snapshot);
  it("prefers HQ's session, else what the T3 server sent", () => {
    const tree = cosmosTree(parsed, undefined);
    const shellFacts = { role: "x", organization: "o", project: "p", runs: [] };
    expect(tree.factsOf({ id: "t-1", source: { cosmos: shellFacts } })?.role).toBe("coop@vhr");
    expect(tree.factsOf({ id: "t-2", source: { cosmos: shellFacts } })?.role).toBe("x");
    expect(tree.projects[0]?.client).toBe("VHR");
  });
  it("takes the console's tree when HQ has not answered", () => {
    const tree = cosmosTree(null, {
      roles: [{ address: "coop@myremotely", organization: "myremotely", project: "myremotely" }],
    });
    expect(tree.roles.map((role) => role.address)).toEqual(["coop@myremotely"]);
    expect(tree.factsOf({ id: "t-1", source: {} })).toBeUndefined();
  });
});

describe("hqSessionsSource", () => {
  const config = {
    hqUrl: "https://cosmos.warmdevs.com/hq",
    operator: { t3User: "taras", actorId: "taras@cosmos" },
  };
  it("needs an operator", () => {
    expect(hqSessionsSource({ hqUrl: config.hqUrl })).toBeNull();
  });
  it("posts a note to the session's note endpoint and reads HQ's answer", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const source = hqSessionsSource(config, async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(
        JSON.stringify({ _tag: "noted", projectSlug: "vhr", runId: "r-1", delivered: true }),
      );
    })!;
    const note = {
      kind: "note" as const,
      actorId: "taras@cosmos",
      t3User: "taras",
      t3ThreadId: "t 1",
      itemId: "i-1",
      at: 1,
      text: "hi",
      signature: "sig",
    };
    expect(await source.note(note)).toEqual({
      _tag: "noted",
      projectSlug: "vhr",
      runId: "r-1",
      delivered: true,
    });
    expect(calls).toEqual([
      { url: "https://cosmos.warmdevs.com/api/cosmos/sessions/t%201/note", body: note },
    ]);
  });
  it("reports an answer it cannot read as unreachable", async () => {
    const source = hqSessionsSource(config, async () => new Response("nope", { status: 502 }))!;
    expect(
      await source.note({
        kind: "note",
        actorId: "a",
        t3User: "u",
        t3ThreadId: "t",
        itemId: "i",
        at: 1,
        signature: "s",
      }),
    ).toEqual({ _tag: "unreachable", reason: "HQ answered 502" });
  });
});

describe("sessionsReadMessage", () => {
  it("signs who reads and when, in canonical JSON", () => {
    expect(
      new TextDecoder().decode(
        sessionsReadMessage({ actorId: "taras@cosmos", t3User: "taras", at: 1797156000000 }),
      ),
    ).toBe(
      '{"actorId":"taras@cosmos","at":1797156000000,"context":"cosmos.t3-sessions-read.v1","t3User":"taras"}',
    );
  });
});
