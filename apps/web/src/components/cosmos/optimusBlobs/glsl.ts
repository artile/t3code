import type { BlobState } from "./motion";

/** The scene is 3 wide and 2.25 high. y = 0 is the top edge of the message field, his floor. */
export const SCENE = { width: 3, height: 2.25, below: 0.2 } as const;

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
#define PI 3.14159265
#define TAU 6.2831853
#define sat(x) clamp(x, 0., 1.)

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
float hash11(float p) { p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float hash31(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec2 hash22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
vec3 hash33(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
/** Value noise, 0..1. */
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + 1.), f.x), f.y); }
float noise(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); vec2 e = vec2(0, 1);
  return mix(mix(mix(hash31(i), hash31(i + e.yxx), f.x), mix(hash31(i + e.xyx), hash31(i + e.yyx), f.x), f.y),
    mix(mix(hash31(i + e.xxy), hash31(i + e.yxy), f.x), mix(hash31(i + e.xyy), hash31(i + e.yyy), f.x), f.y), f.z); }
float fbm(vec3 p) { float a = .5, s = 0.; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 7.1; a *= .5; } return s; }

/** Soft union, cut and overlap; k is the width of the seam. */
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }
float smax(float a, float b, float k) { return -smin(-a, -b, k); }
/** The same with a colour or number that blends over the seam: .x distance, .y weight of b. */
vec2 sminw(float a, float b, float k) { float h = sat(.5 + .5 * (a - b) / k); return vec2(mix(a, b, h) - k * h * (1. - h), h); }

float sdSphere(vec3 p, float r) { return length(p) - r; }
float sdEllipsoid(vec3 p, vec3 r) { float a = length(p / r), b = length(p / (r * r)); return a * (a - 1.) / max(b, 1e-4); }
float sdBox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float sdBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
float sdCapsule(vec3 p, vec3 a, vec3 b, float r) { vec3 q = p - a, d = b - a; return length(q - d * sat(dot(q, d) / dot(d, d))) - r; }
/** A capsule with a radius for each end. */
float sdHorn(vec3 p, vec3 a, vec3 b, float ra, float rb) { vec3 q = p - a, d = b - a; float t = sat(dot(q, d) / dot(d, d)); return length(q - d * t) - mix(ra, rb, t); }
float sdSegment(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, d = b - a; return length(q - d * sat(dot(q, d) / dot(d, d))); }
float sdTorus(vec3 p, float R, float r) { return length(vec2(length(p.xy) - R, p.z)) - r; }
/** A flat outline (distance d) with half thickness h and edge radius r. */
float extrude(float d, float z, float h, float r) { vec2 w = vec2(d + r, abs(z) - h + r); return min(max(w.x, w.y), 0.) + length(max(w, 0.)) - r; }

/**
 * His eye, a slanted slab of light: the outer end is higher. p.x grows outwards from the middle of the
 * eye, r = half its size. shut 1 = a thin line, smile 1 = an arc.
 */
float sdEye(vec2 p, vec2 r, float shut, float smile) {
  vec2 q = p; q.y -= p.x * .25;
  float h = r.y * mix(1., .13, shut);
  float slab = sdBox(q, vec2(r.x, h), min(h, r.y * .55));
  float R = r.x * 1.05, a = abs(length(p + vec2(0., R * .62)) - R);
  float arc = smax(a - r.y * .34, -p.y - r.y * .25, r.y * .3);
  return mix(slab, arc, smoothstep(0., 1., smile));
}

vec3 hex(int c) { return pow(vec3((c >> 16) & 255, (c >> 8) & 255, c & 255) / 255., vec3(2.2)); }
/** Linear light to the screen, with a soft shoulder that keeps red and blue rich. */
vec3 tone(vec3 c) { c = max(c, 0.); c = mix(c, 1. - exp(-c), smoothstep(.6, 1.6, max(c.r, max(c.g, c.b)))); return pow(c, vec3(1. / 2.2)); }
/** Paints \`c\` with alpha \`a\` over the premultiplied \`under\`. */
vec4 over(vec4 under, vec3 c, float a) { return vec4(c * a + under.rgb * (1. - a), a + under.a * (1. - a)); }
/** Coverage of a 2D distance, one pixel soft. */
float cover(float d) { return sat(.5 - d / uPx); }
`;

/** For blobs with \`march: true\`: a camera and light helpers over their \`float map(vec3 p)\`. */
export const GLSL_MARCH = `
float map(vec3 p);
/** A long lens in front of him, a little above. The floor point under him stays at p = 0. */
void camera(vec2 p, out vec3 ro, out vec3 rd) {
  ro = vec3(0., 1.55, 8.5);
  vec3 to = vec3(p, 0.);
  rd = normalize(to - ro);
}
/**
 * The way he moves unless he has a better one: hop, squash, a bend that lets the top trail, and a
 * turn of the whole head to where he looks. Give it the point, map the result.
 */
vec3 alive(vec3 p) {
  p.y -= uHop;
  float sy = 1. - uSquash;
  p.y /= sy; p.xz *= sqrt(sy);
  float h = sat(p.y / 1.8);
  p.x -= uDragX * .16 * h * h; p.y -= uDragY * .05 * h;
  p.xz = rot(uLookX * .42) * p.xz;
  p.yz = rot(uLookY * .22 * h) * p.yz;
  return p;
}
vec3 normalAt(vec3 p, float e) {
  vec2 k = vec2(1, -1) * e;
  return normalize(k.xyy * map(p + k.xyy) + k.yyx * map(p + k.yyx) + k.yxy * map(p + k.yxy) + k.xxx * map(p + k.xxx));
}
/** Hit distance, or -1. edge = coverage: at the outline it falls to 0 over one pixel. */
float march(vec3 ro, vec3 rd, float t0, float t1, int steps, out float edge) {
  float t = t0, near = 1e3, tn = t0;
  edge = 1.;
  for (int i = 0; i < steps; i++) {
    float d = map(ro + rd * t);
    if (d < .0012) return t;
    if (d < near) { near = d; tn = t; }
    t += d * .9;
    if (t > t1) break;
  }
  edge = sat(1. - near / uPx);
  return edge > 0. ? tn : -1.;
}
float occlusion(vec3 p, vec3 n) { float o = 0., w = 1.; for (int i = 1; i < 6; i++) { float h = .035 * float(i * i) * .45 + .012; o += (h - map(p + n * h)) * w; w *= .72; } return sat(1. - 1.6 * o); }
float softShadow(vec3 p, vec3 l, float k) { float r = 1., t = .03; for (int i = 0; i < 18; i++) { float d = map(p + l * t); r = min(r, k * d / t); t += clamp(d, .02, .16); if (r < .01 || t > 2.) break; } return smoothstep(0., 1., sat(r)); }
/** GGX highlight. */
float gloss(vec3 n, vec3 v, vec3 l, float rough) { vec3 h = normalize(v + l); float a = rough * rough, a2 = a * a, nh = sat(dot(n, h)), d = nh * nh * (a2 - 1.) + 1.; float nl = sat(dot(n, l)); return nl * a2 / (PI * d * d) * .25 / max(mix(sat(dot(n, v)), 1., a * .5) * mix(nl, 1., a * .5), .05); }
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
