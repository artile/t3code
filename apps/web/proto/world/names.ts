// Preset names only: the Node half (vite.proto.config.ts, backend.ts) imports this, never the seed.
export const WORLD_PRESETS = ["normal", "empty", "dense", "error"] as const;
export type WorldPreset = (typeof WORLD_PRESETS)[number];

export const parseWorldPreset = (value: unknown): WorldPreset | undefined =>
  WORLD_PRESETS.find((preset) => preset === value);
