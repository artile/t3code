import type { BlobState } from "./motion";

interface BlobBase {
  readonly id: string;
  /** Under his number when the reader picks one. */
  readonly name: string;
}

/** A fragment shader. `glsl` defines `vec4 blob(vec2 p)`: scene point in, premultiplied sRGB out. */
export interface OptimusBlob extends BlobBase {
  readonly glsl: string;
  /** Adds the camera and light helpers; `glsl` then also defines `float map(vec3 p)`. */
  readonly march?: true;
  /**
   * Balls over the picture of `blob()`, moved by the processor and drawn by the graphics chip. `glsl`
   * then also defines `vec4 bead(vec2 q, float kind)`: q is -1..1 over the ball, y up.
   */
  readonly flock?: () => Flock;
}

/** Gives x, y, radius (scene units) and kind of each ball, the far ones first. */
export type Flock = (
  state: Readonly<BlobState>,
  px: number,
) => { readonly count: number; readonly balls: Float32Array };
