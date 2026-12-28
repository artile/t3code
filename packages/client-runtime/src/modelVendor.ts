// Fork: the company behind a model, read from its slug or name, for the sidebar's model logo.
export type ModelVendor = "anthropic" | "openai" | "google" | "deepseek";

// A token boundary: start, end, or a separator such as "/", "-", ".", ":", "[" or a space.
const B = String.raw`(?:^|[\s/._:\[\]-])`;
const E = String.raw`(?=$|[\s/._:\[\]-]|\d)`;

const VENDOR_PATTERNS: ReadonlyArray<readonly [ModelVendor, RegExp]> = [
  ["anthropic", new RegExp(`${B}(?:claude|anthropic|opus|sonnet|haiku|fable)${E}`, "i")],
  [
    "openai",
    new RegExp(`${B}(?:gpt|chatgpt|openai|codex|o[1-9](?:-(?:mini|pro|preview))?)${E}`, "i"),
  ],
  ["google", new RegExp(`${B}(?:gemini|gemma|google)${E}`, "i")],
  ["deepseek", new RegExp(`${B}(?:deepseek|ds)${E}`, "i")],
];

/** The model's vendor, or null when neither the slug nor the name names a known one. */
export function resolveModelVendor(slug: string, name?: string | null): ModelVendor | null {
  for (const text of [slug, name ?? ""]) {
    if (!text) continue;
    for (const [vendor, pattern] of VENDOR_PATTERNS) {
      if (pattern.test(text)) return vendor;
    }
  }
  return null;
}
