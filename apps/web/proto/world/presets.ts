import { CODEX_PROVIDER } from "../../test/fakeEnvironment";
import {
  COSMOS_CONSOLE,
  FRIDMAN,
  MAIN_PROJECT,
  MYREMOTELY,
  NORMAL_THREADS,
  seedThread,
  type ThreadSeed,
  VHR,
  type WorldData,
} from "./seed";

import type { WorldPreset } from "./names";

const projects = [MYREMOTELY, FRIDMAN, VHR];

const normal = (): WorldData => ({
  mainProject: MAIN_PROJECT,
  projects,
  cosmosConsole: COSMOS_CONSOLE,
  threads: NORMAL_THREADS.map(seedThread),
});

const empty = (): WorldData => ({ ...normal(), threads: [] });

const STATES = ["running", "waiting", undefined, "failed", undefined] as const;
const LONG =
  "дуже довга назва, щоб перевірити перенос і обрізання тексту в боковій панелі та заголовку";

const dense = (): WorldData => {
  const extra: ThreadSeed[] = [];
  for (let index = 0; index < 36; index++) {
    const project = projects[index % projects.length]!;
    const status = STATES[index % STATES.length];
    extra.push({
      slug: `dense-cosmos-${index}`,
      title: `coop@${project.title} · задача ${index + 1}${index % 4 === 0 ? ` — ${LONG}` : ""}`,
      project,
      turns: 1 + (index % 6),
      ...(status === undefined ? {} : { status }),
      ...(index % 5 === 2 ? { settled: true as const } : {}),
    });
  }
  for (let index = 0; index < 24; index++) {
    extra.push({
      slug: `dense-t3-${index}`,
      title: `Thread ${index + 1}${index % 5 === 0 ? ` — ${LONG}` : ""}`,
      turns: 1 + (index % 8),
      ...(index % 3 === 0 ? { status: "running" as const } : {}),
    });
  }
  return { ...normal(), threads: [...NORMAL_THREADS, ...extra].map(seedThread) };
};

const error = (): WorldData => ({
  ...normal(),
  threads: NORMAL_THREADS.map((seed, index) =>
    seedThread(index % 2 === 0 ? { ...seed, status: "failed" } : seed),
  ),
  providers: [
    {
      ...CODEX_PROVIDER,
      status: "error",
      auth: { status: "unauthenticated" },
      message: "proto: provider is signed out",
    },
  ],
  rejectCommands: "proto: the server refused this command (error preset)",
});

export const buildWorld = (preset: WorldPreset): WorldData =>
  ({ normal, empty, dense, error })[preset]();
