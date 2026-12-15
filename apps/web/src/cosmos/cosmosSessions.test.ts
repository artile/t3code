import { describe, expect, it } from "vite-plus/test";

import {
  cosmosTree,
  hqApiOrigin,
  hqSessionsSource,
  parseHqThreads,
  parseSessionsSnapshot,
  sessionsFromHq,
} from "./cosmosSessions";
import { hqReadMessage } from "./sparkSignature";

// HQ's answer, as COSM-673 documents it.
const hqAnswer = {
  viewer: { actorId: "founder-tao", as: null, roles: null },
  at: "2026-12-15T16:00:00Z",
  threads: [
    {
      t3ThreadId: "t-9",
      organization: "cosmos",
      project: "vhr",
      client: "vhr",
      role: "coop@vhr",
      state: "waiting",
      waitingFor: { kind: "decisionCard", text: "Decision card: reply to VHR", ids: ["card-1"] },
      chatPost: {
        channel: "telegram",
        chatRoomId: "telegram:-100",
        chatRoom: "VHR Telegram",
        sealed: true,
        at: "2026-12-15T15:59:00Z",
      },
      runs: [{ id: "coop-vhr-3", state: "waiting", startedAt: "2026-12-15T15:59:10Z" }],
      lastActivityAt: "2026-12-15T15:59:30Z",
    },
  ],
};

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
  it("passes HQ's refusal on", async () => {
    const source = hqSessionsSource(
      config,
      async () =>
        new Response(JSON.stringify({ refusal: "noThread", reason: "no such thread" }), {
          status: 404,
        }),
    )!;
    expect(
      await source.note({
        kind: "note",
        actorId: "a",
        t3User: "u",
        t3ThreadId: "t",
        itemId: "i",
        at: 1,
        text: "x",
        signature: "s",
      }),
    ).toEqual({ _tag: "refused", status: 404, refusal: "noThread", reason: "no such thread" });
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

describe("sessionsFromHq", () => {
  it("takes HQ's names as they are, the waiting text, the Run state and a sealed Chat Post", () => {
    const answer = parseHqThreads(hqAnswer);
    expect(answer).not.toBeNull();
    const snapshot = sessionsFromHq(answer!);
    expect(snapshot.projects).toEqual([{ slug: "vhr", organization: "cosmos", client: "vhr" }]);
    expect(snapshot.roles).toEqual([
      { address: "coop@vhr", organization: "cosmos", project: "vhr" },
    ]);
    const [session] = snapshot.sessions;
    expect(session?.state).toBe("waiting");
    expect(session?.waitingFor).toBe("Decision card: reply to VHR");
    expect(session?.runs[0]?.status).toBe("waiting");
    expect(session?.chatPost?.text).toBeUndefined();
    expect(parseHqThreads({ threads: "nope" })).toBeNull();
  });
  it("reads a Role's reach from a view-as read", async () => {
    const paths: string[] = [];
    const source = hqSessionsSource(
      {
        hqUrl: "https://hq.example.ts.net:8443",
        operator: { t3User: "tao", actorId: "founder-tao" },
      },
      async (input) => {
        paths.push(String(input));
        return new Response(
          JSON.stringify({
            ...hqAnswer,
            viewer: {
              actorId: "founder-tao",
              as: "coop@myremotely",
              roles: ["coop@myremotely", "coop@vhr"],
            },
          }),
        );
      },
      async () => ({}),
    )!;
    expect(await source.reach("coop@myremotely")).toEqual(["coop@myremotely", "coop@vhr"]);
    expect(paths).toEqual([
      "https://hq.example.ts.net:8443/api/cosmos/sessions?as=coop%40myremotely",
    ]);
  });
});

describe("hqReadMessage", () => {
  it("signs the Actor, method, path and time like @cosmos/spark/hq-read", () => {
    expect(
      new TextDecoder().decode(
        hqReadMessage({
          actorId: "founder-tao",
          method: "get",
          path: "/api/cosmos/sessions?as=coop@myremotely",
          at: 1797156000000,
        }),
      ),
    ).toBe(
      '{"actorId":"founder-tao","at":1797156000000,"context":"cosmos.hq-read.v1","method":"GET","path":"/api/cosmos/sessions?as=coop@myremotely"}',
    );
  });
});
