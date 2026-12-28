import type { BlobState } from "./motion";

/** The scene in units. y = 0 is the lower edge of the message field, his floor. */
export const SCENE = { width: 2.3, height: 1.98, below: 0.02 } as const;

/** `uTime`, `uLookX` and so on: one float for each number of BlobState. */
export const uniformName = (key: string) => `u${key[0]!.toUpperCase()}${key.slice(1)}`;

export const glslHead = (keys: readonly (keyof BlobState)[]) => `#version 300 es
precision highp float;
precision highp int;
uniform float ${keys.map(uniformName).join(", ")};
uniform vec2 uOrigin;
/** Scene units in one pixel. */
uniform float uPx;
out vec4 outColor;
#define sat(x) clamp(x, 0., 1.)
`;

export const GLSL_MAIN = `
void main() {
  vec4 c = blob(uOrigin + gl_FragCoord.xy * uPx);
  outColor = vec4(min(c.rgb, vec3(c.a)), c.a);
}
`;

export const GLSL_BALL_MAIN = `
in vec3 vBall;
void main() {
  vec2 q = (gl_PointCoord - .5) * vec2(2., -2.) * vBall.y;
  if (dot(q, q) > 1.) discard;
  vec4 c = bead(q, vBall.x) * sat((1. - length(q)) * vBall.z);
  outColor = vec4(min(c.rgb, vec3(c.a)), c.a);
}
`;
/** The ball gets one pixel more than its size, for a soft edge. */
export const BALL_VERTEX = `#version 300 es
layout(location = 0) in vec4 ball;
uniform float uPx;
out vec3 vBall;
void main() {
  float r = ball.z / uPx;
  gl_Position = vec4(ball.x / ${SCENE.width / 2}, (ball.y + ${SCENE.below}) / ${SCENE.height / 2} - 1., 0., 1.);
  gl_PointSize = 2. * r + 1.;
  vBall = vec3(ball.w, 1. + .5 / r, r + .5);
}`;
