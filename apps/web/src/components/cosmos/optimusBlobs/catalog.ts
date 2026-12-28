import type { OptimusBlob } from "./blob";

/** The heads, in the order of their numbers. Each one loads when somebody looks at it. */
export const OPTIMUS_BLOBS: readonly {
  readonly id: string;
  readonly name: string;
  readonly load: () => Promise<{ readonly default: OptimusBlob }>;
}[] = [
  { id: "plush", name: "Плюш", load: () => import("./blobs/plush") },
  { id: "jelly", name: "Желе", load: () => import("./blobs/jelly") },
  { id: "mercury", name: "Ртуть", load: () => import("./blobs/mercury") },
  { id: "clay", name: "Пластилін", load: () => import("./blobs/clay") },
  { id: "lava", name: "Лава", load: () => import("./blobs/lava") },
  { id: "balloon", name: "Кулька", load: () => import("./blobs/balloon") },
  { id: "swarm", name: "Рій", load: () => import("./blobs/swarm") },
  { id: "transformer", name: "Вантажик", load: () => import("./blobs/transformer") },
  { id: "ink", name: "Чорнило", load: () => import("./blobs/ink") },
  { id: "mochi", name: "Моті", load: () => import("./blobs/mochi") },
];

/** The head the app shows until the reader picks another. */
export const DEFAULT_BLOB = "plush";
