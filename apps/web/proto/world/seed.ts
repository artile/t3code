// The proto World's data: projects, the CosmOS console and threads. Plain values, so an agent
// adds a field here when the UI needs one (see proto/proto.md).
import {
  type CosmosConsoleConfig,
  ProjectId,
  type OrchestrationV2ShellThreadStatus,
} from "@t3tools/contracts";

import { type FakeThread, threadWithHistory } from "../../test/fakeEnvironment";

export interface WorldProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface WorldData {
  /** The render project of the fake environment, renamed to a normal (non-CosmOS) project. */
  readonly mainProject: Omit<WorldProject, "id">;
  readonly projects: ReadonlyArray<WorldProject>;
  readonly cosmosConsole: CosmosConsoleConfig | undefined;
  readonly threads: ReadonlyArray<FakeThread>;
  readonly providers?: ReadonlyArray<unknown>;
  /** Every dispatched command fails with this message, like a server that refuses. */
  readonly rejectCommands?: string;
}

const cosmosProject = (slug: string): WorldProject => ({
  id: ProjectId.make(`project-${slug}`),
  title: slug,
  workspaceRoot: `/root/TAO/Projects/${slug}`,
});

export const MYREMOTELY = cosmosProject("myremotely");
export const FRIDMAN = cosmosProject("fridman-properties");
export const VHR = cosmosProject("vhr");

export const COSMOS_CONSOLE: CosmosConsoleConfig = {
  hqUrl: "https://cosmos.warmdevs.com/hq",
  decisionsUrl: "https://cosmos.warmdevs.com/hq/decisions",
  category: "CosmOS",
  organizations: [{ id: "cosmos" }, { id: "myremotely" }],
  projects: [
    { slug: "myremotely", organization: "myremotely" },
    { slug: "vhr", organization: "myremotely" },
    { slug: "fridman-properties", organization: "cosmos" },
  ],
  bindings: [
    { organization: "myremotely", project: "myremotely", t3Project: MYREMOTELY.id },
    { organization: "myremotely", project: "vhr", t3Project: VHR.id },
    { organization: "cosmos", project: "fridman-properties", t3Project: FRIDMAN.id },
  ],
  view: { filter: { kind: "all" }, grouping: "organization-project" },
};

export interface ThreadSeed {
  readonly slug: string;
  readonly title: string;
  readonly project?: WorldProject;
  readonly turns: number;
  readonly status?: OrchestrationV2ShellThreadStatus;
  readonly settled?: true;
}

export const seedThread = (seed: ThreadSeed): FakeThread => ({
  ...threadWithHistory(seed.slug, seed.turns),
  title: seed.title,
  ...(seed.project === undefined ? {} : { projectId: seed.project.id }),
  ...(seed.status === undefined ? {} : { status: seed.status }),
  ...(seed.settled === undefined ? {} : { settled: seed.settled }),
});

/** 7 CosmOS threads in mixed states and 3 normal threads. */
export const NORMAL_THREADS: ReadonlyArray<ThreadSeed> = [
  {
    slug: "cosmos-mr-telegram",
    title: "coop@myremotely · Telegram: тест @aplink_aibot",
    project: MYREMOTELY,
    turns: 2,
    status: "running",
  },
  {
    slug: "cosmos-mr-weekly",
    title: "coop@myremotely · тижневий звіт Project",
    project: MYREMOTELY,
    turns: 3,
    status: "waiting",
  },
  {
    slug: "cosmos-mr-hq",
    title: "coop@myremotely · HQ Decision card",
    project: MYREMOTELY,
    turns: 4,
    settled: true,
  },
  {
    slug: "cosmos-fp-lease",
    title: "coop@fridman-properties · договір оренди",
    project: FRIDMAN,
    turns: 2,
    status: "running",
  },
  {
    slug: "cosmos-fp-inbox",
    title: "coop@fridman-properties · вхідні листи",
    project: FRIDMAN,
    turns: 1,
  },
  {
    slug: "cosmos-vhr-pilot",
    title: "coop@vhr · Pilot: графік змін",
    project: VHR,
    turns: 3,
    status: "waiting",
  },
  {
    slug: "cosmos-vhr-done",
    title: "coop@vhr · онбординг Client",
    project: VHR,
    turns: 5,
    settled: true,
  },
  { slug: "t3-sidebar", title: "Sidebar: ширина колонки", turns: 2 },
  { slug: "t3-proto", title: "Proto layer for Tao Code", turns: 3, status: "running" },
  { slug: "t3-release", title: "Nightly release notes", turns: 1, settled: true },
];

export const MAIN_PROJECT = { title: "t3code", workspaceRoot: "/root/TAO/Tools/t3code" };
