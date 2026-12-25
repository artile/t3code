import type { CosmosRole } from "@t3tools/contracts/cosmosConsole";
import { describe, expect, it } from "vite-plus/test";

import { cosmosAccess, groupCosmosTab, orderCosmosCoopList } from "./cosmosTab";

const roles: CosmosRole[] = [
  {
    address: "coop@myremotely",
    organization: "myremotely",
    project: "myremotely",
    supervises: ["coop@fridman-properties"],
  },
  { address: "coop@fridman-properties", organization: "cosmos", project: "fridman-properties" },
  { address: "coop@vhr", organization: "myremotely", project: "vhr" },
];

const thread = (key: string, role: CosmosRole, status: "running" | "completed", at: string) => ({
  key,
  title: key,
  updatedAt: at,
  source: {
    status,
    cosmos: {
      role: role.address,
      organization: role.organization,
      project: role.project,
      runs: [],
    },
  },
});

const threads = [
  thread("mr-done", roles[0]!, "completed", "2026-12-15T10:00:00Z"),
  thread("mr-live", roles[0]!, "running", "2026-12-15T09:00:00Z"),
  thread("fp", roles[1]!, "completed", "2026-12-15T08:00:00Z"),
  thread("vhr", roles[2]!, "completed", "2026-12-15T07:00:00Z"),
];

describe("groupCosmosTab", () => {
  it("groups Organization › Project › Role with live Runs first", () => {
    const groups = groupCosmosTab({
      threads,
      organizations: [{ id: "cosmos" }, { id: "myremotely" }],
      roles,
      viewAs: null,
    });
    expect(groups.map((group) => group.organization)).toEqual(["cosmos", "myremotely"]);
    const myremotely = groups[1]!.projects[0]!.roles[0]!;
    expect(myremotely.threads.map((entry) => entry.key)).toEqual(["mr-live", "mr-done"]);
  });

  it("keeps only the threads a Role sees when viewing as it", () => {
    const keys = (viewAs: string) =>
      groupCosmosTab({ threads, organizations: [], roles, viewAs }).flatMap((organization) =>
        organization.projects.flatMap((project) =>
          project.roles.flatMap((role) => role.threads.map((entry) => entry.key)),
        ),
      );
    expect(keys("coop@myremotely").toSorted()).toEqual(["fp", "mr-done", "mr-live"]);
    expect(keys("coop@fridman-properties")).toEqual(["fp"]);
  });
});

describe("cosmosAccess", () => {
  it("says why a Role sees another Role's threads, or that it does not", () => {
    const [myremotely] = cosmosAccess(roles, threads);
    expect(myremotely!.sees).toEqual([
      { address: "coop@myremotely", reason: "own", threadCount: 2 },
      { address: "coop@fridman-properties", reason: "supervises", threadCount: 1 },
      { address: "coop@vhr", reason: "none", threadCount: 1 },
    ]);
  });
});

describe("orderCosmosCoopList", () => {
  const thread = (id: string, updatedAt: string) => ({
    key: id,
    id,
    title: id,
    updatedAt,
    source: { status: "completed" as const },
  });

  it("sorts every thread by activity, also a Cooperator the console does not name", () => {
    const rows = orderCosmosCoopList({
      threads: [
        thread("coop-fp", "2026-12-18T01:00:00.000Z"),
        thread("coop-vhr", "2026-12-19T22:00:00.000Z"),
        thread("vhr-session", "2026-12-18T02:00:00.000Z"),
        thread("coop-mal", "2026-12-19T21:00:00.000Z"),
      ],
      coops: [
        { project: "vhr", threadId: "coop-vhr" },
        { project: "fp", threadId: "coop-fp" },
      ],
      threadIdOf: (row) => row.id,
      activityOf: (row) => row.updatedAt,
    });
    expect(rows.map((row) => [row.thread.id, row.coop])).toEqual([
      ["coop-vhr", true],
      ["coop-mal", false],
      ["vhr-session", false],
      ["coop-fp", true],
    ]);
  });
});
