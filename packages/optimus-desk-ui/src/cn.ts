import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["2xs", "3xs", "4xs", "5xs"] } },
});

export type ClassInput = string | false | null | undefined | readonly ClassInput[];

function flatten(inputs: readonly ClassInput[], out: string[]) {
  for (const item of inputs) {
    if (!item) continue;
    if (typeof item === "string") {
      out.push(item);
    } else {
      flatten(item, out);
    }
  }
}

export function cn(...inputs: readonly ClassInput[]): string {
  const parts: string[] = [];
  flatten(inputs, parts);
  return twMerge(parts.join(" "));
}
