import { projectMonogram } from "@t3tools/shared/projectMonogram";

import type { DeskProjectIconSpec } from "./types.ts";

export const DESK_PROJECT_ICON_COLORS = [
  "gray",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
] as const;

export type DeskProjectIconColor = (typeof DESK_PROJECT_ICON_COLORS)[number];

const COLOR_CLASS_MAP: Readonly<Record<DeskProjectIconColor, string>> = {
  gray: "text-gray-600 dark:text-gray-400",
  red: "text-red-600 dark:text-red-400",
  orange: "text-orange-600 dark:text-orange-400",
  amber: "text-amber-600 dark:text-amber-400",
  yellow: "text-yellow-600 dark:text-yellow-400",
  lime: "text-lime-600 dark:text-lime-400",
  green: "text-green-600 dark:text-green-400",
  emerald: "text-emerald-600 dark:text-emerald-400",
  teal: "text-teal-600 dark:text-teal-400",
  cyan: "text-cyan-600 dark:text-cyan-400",
  sky: "text-sky-600 dark:text-sky-400",
  blue: "text-blue-600 dark:text-blue-400",
  indigo: "text-indigo-600 dark:text-indigo-400",
  violet: "text-violet-600 dark:text-violet-400",
  purple: "text-purple-600 dark:text-purple-400",
  fuchsia: "text-fuchsia-600 dark:text-fuchsia-400",
  pink: "text-pink-600 dark:text-pink-400",
  rose: "text-rose-600 dark:text-rose-400",
};

export function deskProjectColorClassName(color: string | undefined): string {
  if (color && color in COLOR_CLASS_MAP) {
    return COLOR_CLASS_MAP[color as DeskProjectIconColor];
  }
  return COLOR_CLASS_MAP.blue;
}

/** Matches `apps/web/src/projectIdentity.ts` so fallback colors match T3 exactly. */
export function deskProjectColorForName(projectName: string): DeskProjectIconColor {
  const seed = projectName.normalize("NFKC").trim().toLocaleLowerCase("en-US") || "project";
  let index = 0;
  for (const glyph of seed) {
    index = (index * 31 + (glyph.codePointAt(0) ?? 0)) % DESK_PROJECT_ICON_COLORS.length;
  }
  return DESK_PROJECT_ICON_COLORS[index] ?? "blue";
}

export function deriveDeskProjectMonogram(
  projectName: string,
): Extract<DeskProjectIconSpec, { readonly kind: "monogram" }> {
  return {
    kind: "monogram",
    text: projectMonogram(projectName),
    color: deskProjectColorForName(projectName),
  };
}
