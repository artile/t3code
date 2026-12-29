import { type CxOptions, cx } from "class-variance-authority";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["2xs", "3xs", "4xs", "5xs"] } },
});

/** Stands in for `cn` of `~/lib/utils` (see vite.config.mjs). */
export const cn = (...inputs: CxOptions) => twMerge(cx(inputs));
