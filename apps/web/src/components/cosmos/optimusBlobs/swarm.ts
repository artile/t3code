import type { OptimusBlob } from "./blob";

const { abs, cos, exp, max, min, sin, sqrt, PI } = Math;
const TAU = PI * 2;
const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ease = (v: number) => ((v = sat(v)), v * v * (3 - 2 * v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// The kinds of beads. Their colours are in the shader, in the same order.
const [BLUE, RED, STEEL, NIGHT, EYE, SPARK, AMBER] = [0, 1, 2, 3, 4, 5, 6];

// The head as a distance field. Used once, to find a place for each bead.
const long = (x: number, y: number, z: number) => sqrt(x * x + y * y + z * z);
const box = (x: number, y: number, z: number, a: number, b: number, c: number, r: number) => {
  const i = abs(x) - a + r;
  const j = abs(y) - b + r;
  const k = abs(z) - c + r;
  return long(max(i, 0), max(j, 0), max(k, 0)) + min(max(i, j, k), 0) - r;
};
/** A cone with round ends along (a, b, c) from the origin. */
const horn = (
  x: number,
  y: number,
  z: number,
  a: number,
  b: number,
  c: number,
  r: number,
  s: number,
) => {
  const t = sat((x * a + y * b + z * c) / (a * a + b * b + c * c));
  return long(x - a * t, y - b * t, z - c * t) - mix(r, s, t);
};
let paint = 0;
let isFin = false;
function head(x: number, y: number, z: number) {
  x = abs(x);
  const k = long(x / 0.64, (y - 0.9) / 0.62, (z + 0.05) / 0.56);
  const dome = (k * (k - 1)) / max(long(x / 0.41, (y - 0.9) / 0.384, (z + 0.05) / 0.314), 1e-4);
  const jaw = box(x, y - 0.52, z + 0.08, 0.6, 0.38, 0.42, 0.16);
  const seam = max(0.2 - abs(dome - jaw), 0);
  // The face is cut into the helmet, the brow hangs over it.
  let d = max(
    min(dome, jaw) - seam * seam * 1.25,
    -box(x, y - 0.55, z - 0.5, 0.46, 0.47, 0.36, 0.1),
  );
  d = min(d, horn(x - 0.05, y - 0.985, z - 0.5, 0.46, 0.03, -0.17, 0.08, 0.1));
  d = min(d, horn(x - 0.55, y - 0.74, z * 0.8 - 0.2, -0.12, -0.6, 0.12, 0.16, 0.1));
  paint = BLUE;
  isFin = false;
  const put = (e: number, colour: number) => {
    if (e < d) paint = colour;
    d = min(d, e);
  };
  put(box(x, y - 0.6, z - 0.12, 0.47, 0.42, 0.29, 0.12), NIGHT);
  put(horn(x * 0.86, y - 1.02, z - 0.5, 0, 0.5, -0.24, 0.1, 0.17), RED);
  put(max(long(y - 0.7, z - 0.03, 0) - 0.25, abs(x - 0.71) - 0.1), RED);
  put(
    box(x, y - 0.33, z - 0.36 + x * 0.22, 0.39 - 0.3 * sat(0.32 - y), 0.31 - 0.14 * x, 0.24, 0.09),
    STEEL,
  );
  const up = sat((y - 0.7) / 0.95);
  const fin = box(
    x - 0.78 - 0.09 * up,
    y - 1.13,
    (z + 0.02 + 0.06 * up) / 1.6,
    0.115 - 0.055 * up,
    0.56,
    0.12 - 0.04 * up,
    0.045,
  );
  isFin = fin < d;
  put(fin, BLUE);
  return d;
}

const HEART = 2;
interface Bead {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  r: number;
  paint: number;
  /** Height in the fin, 0 when it is in no fin. */
  fin: number;
  /** 0 on the skin, 1 under it to close the gaps, HEART = one of the few large ones that fill him. */
  under: number;
  /** Where it lies when he sleeps. */
  sx: number;
  sy: number;
  sz: number;
  /** Light that reaches it: from all sides, and from the lamp. `eye` = how close to an eye. */
  ao: number;
  sun: number;
  eye: number;
  // Its own three chances.
  a: number;
  b: number;
  c: number;
}

function build() {
  let seed = 7;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const beads: Bead[] = [];
  const add = (bead: Partial<Bead>) => {
    const all = {
      x: 0,
      y: 0,
      z: 0,
      nx: 0,
      ny: 0,
      nz: 1,
      r: 0,
      paint: NIGHT,
      fin: 0,
      under: 0,
      sx: 0,
      sy: 0,
      sz: 0,
    };
    beads.push({ ...all, ao: 1, sun: 1, eye: 0, a: random(), b: random(), c: random(), ...bead });
  };
  const CELL = 0.066;
  const grid: Bead[][] = Array.from({ length: 40 * 34 * 28 }, () => []);
  const cell = (x: number, y: number, z: number) =>
    (((x + 1.2) / CELL) | 0) + 40 * ((((y + 0.12) / CELL) | 0) + 34 * (((z + 0.6) / CELL) | 0));
  const free = (x: number, y: number, z: number, r: number) => {
    const home = cell(x, y, z);
    for (let k = -1360; k <= 1360; k += 1360)
      for (let j = -40; j <= 40; j += 40)
        for (let i = -1; i < 2; i++)
          for (const o of grid[home + i + j + k]!) {
            const s = (r + o.r) * 0.76;
            if ((x - o.x) ** 2 + (y - o.y) ** 2 + (z - o.z) ** 2 < s * s) return false;
          }
    return true;
  };
  const tryAt = (x: number, y: number, z: number, r: number) => {
    let d = head(x, y, z);
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let step = 0; step < 3 && (step === 0 || abs(d) > 0.002); step++) {
      const e = 0.004;
      const p = head(x + e, y - e, z - e);
      const q = head(x - e, y - e, z + e);
      const s = head(x - e, y + e, z - e);
      const t = head(x + e, y + e, z + e);
      nx = p - q - s + t;
      ny = s + t - p - q;
      nz = q + t - p - s;
      const l = 1 / (long(nx, ny, nz) || 1);
      x -= (nx *= l) * d;
      y -= (ny *= l) * d;
      z -= (nz *= l) * d;
      d = head(x, y, z);
    }
    if (nz < -0.6 || abs(d) > 0.006 || y < 0.01 || !free(x, y, z, r)) return;
    if (r > 0.025 && (paint === NIGHT || (paint === STEEL && r > 0.03))) return;
    const eye =
      paint === NIGHT ? exp(-(((abs(x) - 0.22) / 0.16) ** 2) - ((y - 0.745) / 0.1) ** 2) : 0;
    add({ x, y, z, nx, ny, nz, r, paint, eye, fin: isFin ? sat((y - 0.7) / 0.95) : 0 });
    grid[cell(x, y, z)]!.push(beads.at(-1)!);
  };
  // Some large beads anywhere, then each bead looks for room beside it for smaller ones.
  for (let n = 0; n < 9000; n++) {
    const [x, y, z] = [random() * 2 - 1, random() * 1.72, random() * 1.25 - 0.45];
    if (abs(head(x, y, z)) < 0.08) tryAt(x, y, z, n < 6000 ? 0.036 : 0.018);
  }
  for (const [r, tries] of [
    [0.026, 9],
    [0.018, 12],
  ] as const)
    for (let i = 0; i < beads.length; i++) {
      const o = beads[i]!;
      const turn = random() * TAU;
      const flat = 1 / (long(o.nx, o.nz, 0) || 1);
      for (let n = 0; n < tries; n++) {
        const far = (r + o.r) * (0.88 + 0.25 * random());
        const u = cos(turn + (n / tries) * TAU) * far;
        const v = sin(turn + (n / tries) * TAU) * far;
        let x = o.x + (u * o.nz - v * o.nx * o.ny) * flat;
        let y = o.y + v / flat;
        let z = o.z - (u * o.nx + v * o.nz * o.ny) * flat;
        const d = head(x, y, z);
        x -= o.nx * d;
        y -= o.ny * d;
        z -= o.nz * d;
        if (free(x, y, z, r * 0.9)) tryAt(x, y, z, r);
      }
    }
  beads.forEach((o, i) => {
    let close = 0;
    for (const h of [0.04, 0.1, 0.2])
      close += (h - head(o.x + o.nx * h, o.y + o.ny * h, o.z + o.nz * h)) / h;
    o.ao = sat(1.05 - close * 0.36);
    let s = 1;
    for (let t = 0.06; t < 0.6; t += 0.15)
      s = min(s, 0.5 + (head(o.x - 0.4 * t, o.y + 0.75 * t, o.z + 0.55 * t) * 1.25) / t);
    o.sun = 0.35 + 0.65 * ease(s);
    if (i % 4 === 0)
      add({
        ...o,
        x: o.x - o.nx * 0.06,
        y: max(o.y - o.ny * 0.06, 0.05),
        z: o.z - o.nz * 0.06,
        r: 0.052 - 0.014 * o.fin,
        under: 1,
      });
  });
  for (const [x, y, z, r] of [
    [0, 0.9, -0.12, 0.46],
    [0, 0.62, -0.12, 0.46],
    [-0.26, 0.4, 0, 0.3],
    [0.26, 0.4, 0, 0.3],
    [0, 0.4, 0.2, 0.26],
    [0, 0.72, 0.14, 0.2],
    [0, 1.16, 0.16, 0.18],
    [-0.24, 0.72, 0.16, 0.18],
    [0.24, 0.72, 0.16, 0.18],
    [-0.44, 0.6, 0.1, 0.17],
    [0.44, 0.6, 0.1, 0.17],
  ] as const)
    add({ x, y, z, r, under: HEART, paint: z === 0.2 ? STEEL : NIGHT });
  // Asleep: a low heap. The fins and the crest still stand out of it, a few beads roll away.
  for (const o of beads) {
    const wide = 1.04 + 0.3 * (1 - o.y / 1.75) ** 2;
    const skin = o.under === 0 ? 1 : 0;
    const crest = o.paint === RED && abs(o.x) < 0.3 ? sat((o.y - 1) / 0.6) : 0;
    o.sx = o.x * wide + Math.sign(o.x) * 0.14 * o.fin + skin * (o.a - 0.5) * 0.05;
    o.sy = max(o.y * 0.44 + 0.2 * o.fin + 0.08 * crest - skin * o.b * 0.02 - o.under * 0.025, o.r);
    o.sz = o.z * wide;
    if (!skin || o.r > 0.025 || o.c < 0.96) continue;
    o.sx = (o.a < 0.5 ? -1 : 1) * (0.85 + o.b * 0.45);
    o.sy = o.r;
    o.sz = ((o.c * 90) % 1) - 0.3;
  }
  return beads;
}

const EYE_BEADS = 70;
const ORB_BEADS = 46;
const WAVES = 12;
const LENS = 7;
let flock: Bead[] | null = null;

export default {
  id: "swarm",
  glsl: `
const vec3 RAMPS[21] = vec3[21](
  vec3(.020, .043, .227), vec3(.078, .282, .918), vec3(.427, .706, 1.),
  vec3(.227, .012, .071), vec3(.910, .125, .165), vec3(1., .561, .416),
  vec3(.169, .200, .314), vec3(.663, .714, .812), vec3(1., 1., 1.),
  vec3(.012, .020, .059), vec3(.078, .110, .235), vec3(.314, .408, .690),
  vec3(.039, .498, .878), vec3(.345, .878, 1.), vec3(1., 1., 1.),
  vec3(.039, .361, .941), vec3(.208, .706, 1.), vec3(.918, .988, 1.),
  vec3(.851, .478, .031), vec3(1., .761, .227), vec3(1., .965, .812));
vec4 bead(vec2 q, float kind) {
  float row = floor(kind), v = fract(kind) * 1.05, z = sqrt(max(0., 1. - dot(q, q)));
  float lit = dot(vec3(q, z), vec3(-.42, .62, .66));
  bool lamp = row > 3.5;
  float t = lamp ? sat(v * .75 + .3 * z) : sat(v * (.72 + .42 * lit) + .1 * (lit - .4));
  int i = int(row) * 3;
  vec3 c = t < .5 ? mix(RAMPS[i], RAMPS[i + 1], t * 2.) : mix(RAMPS[i + 1], RAMPS[i + 2], t * 2. - 1.);
  return vec4(lamp ? c : mix(c, vec3(1.), pow(max(0., lit), 18.) * (.1 + .42 * v)), 1.);
}
// Only the shade on the field; the beads come over it.
vec4 blob(vec2 p) {
  float d = length(p / vec2(mix(.92, 1.12, 1. - uAwake) * (1. - uHop * .7), .075));
  float deep = uArrive * uArrive * .42 * (1. - uHop * 1.8);
  float a = d < .6 ? mix(1., .55, d / .6) : mix(.55, 0., sat((d - .6) / .4));
  return vec4(6., 8., 30., 255.) / 255. * deep * a;
}
`,
  flock: () => {
    const beads = (flock ??= build());
    const total = beads.length + EYE_BEADS * 2 + ORB_BEADS;
    // On the screen: x, y, radius and kind; then the same from the back to the front.
    const spot = new Float32Array(total * 4);
    const balls = new Float32Array(total * 4);
    const depth = new Uint8Array(total);
    const starts = new Uint16Array(257);
    // Seconds since each of these. A key stroke moves its own few beads.
    const strokes = new Float32Array(WAVES).fill(9);
    let stroke = 0;
    let poked = 9;
    let burst = 9;
    let rung = 9;
    const last = { time: -1, key: 0, poke: 0, sent: 0, ping: 0 };

    return (s, px) => {
      const fresh = last.time < 0;
      const dt = fresh ? 0 : sat(s.time - last.time);
      // The first picture has no past: show the middle of the act.
      const begin = fresh ? 0.2 : 0;
      for (let i = 0; i < WAVES; i++) strokes[i]! += dt;
      if (s.key > last.key + 0.15) strokes[(stroke = (stroke + 1) % WAVES)] = begin;
      poked = s.poke > last.poke + 0.3 ? begin : poked + dt;
      burst = s.sent > 0.05 && last.sent <= 0.05 ? begin : burst + dt;
      rung = s.ping > last.ping + 0.3 ? begin : rung + dt;
      last.time = s.time;
      last.key = s.key;
      last.poke = s.poke;
      last.sent = s.sent;
      last.ping = s.ping;

      const sy = 1 - s.squash;
      const sx = 1 / sqrt(sy);
      const nap = 1 - s.awake;
      const cy = cos(s.lookX * 0.44);
      const zy = sin(s.lookX * 0.44);
      const cp = cos(s.lookY * 0.2 * s.awake);
      const zp = sin(s.lookY * 0.2 * s.awake);
      const pop = (burst / 0.1) * exp(1 - burst / 0.1);
      const ring = exp(-poked * 4.5);
      const bell = exp(-rung * 3.5) * sat(rung * 14);
      const giggle = sin(poked * 42) * 0.022 * ring;
      const caret = s.lookX * 0.62;
      const wind = s.time * 0.9;
      let drawn = 0;
      starts.fill(0);

      // A bead in the space of the head: turn, squash, look through the lens, note the depth.
      const place = (
        x: number,
        y: number,
        z: number,
        r: number,
        lag: number,
        row: number,
        shade: number,
      ) => {
        const h = sat(y / 1.7);
        const w = z * cy - x * zy;
        const d = w * cp - (y - 0.45) * zp;
        const k = LENS / (LENS - d * sx);
        const wx = (x * cy + z * zy) * sx + s.dragX * (0.13 * h * h + lag * 0.1) + giggle * h;
        const wy =
          (0.45 + (y - 0.45) * cp + w * zp) * sy + 0.8 * s.hop + s.dragY * (0.04 * h + lag * 0.07);
        spot[drawn * 4] = wx * k;
        spot[drawn * 4 + 1] = 1.35 + (wy - 1.35) * k;
        spot[drawn * 4 + 2] = max(r * k, 0.7 * px);
        spot[drawn * 4 + 3] = row + sat(shade) / 1.05;
        const slot = min(255, max(0, (d + 1.3) * 98)) | 0;
        depth[drawn++] = slot;
        starts[slot + 1]!++;
      };

      for (const o of beads) {
        const { a, b, c, nx, ny, nz } = o;
        let row = o.paint;
        const skin = o.under === 0;
        // The small ones go on journeys.
        const loose = skin && o.r < 0.02 && row !== NIGHT;
        const face = row === NIGHT || row === STEEL;
        const front = (nz * cy - nx * zy) * cp - ny * zp;
        const stream = loose ? ease(s.send * 1.5 - b * 0.5) : 0;
        if (front < -0.2 && stream === 0 && (skin || abs(o.x) < 0.4)) continue;
        const settle = ease(nap * 1.5 - a * 0.5);
        const gust =
          (sin(o.x * 3.1 + o.y * 2.3 - wind * 1.5) + sin(o.y * 4.7 - o.z * 3 + wind + 1.7)) *
          s.awake;
        let out = 0;
        let lift = 0;
        let { r } = o;
        if (skin) {
          out = 0.006 * gust;
          if (loose && c > 0.86)
            out += (c - 0.86) * (0.3 + 0.2 * sin(wind * 1.3 + a * TAU)) * s.awake;
          // Beads rise under his eye as it follows the caret.
          const near = exp(-((o.x - caret) ** 2) * 26);
          out += s.typing * near * (0.018 + 0.018 * sin(o.y * 13 + s.flow * 2.6));
          const t = c < 0.3 ? strokes[(c * 40) | 0]! / 0.55 : 1;
          if (t < 1) {
            const jump = sin(t * PI) * (0.3 + 0.6 * near);
            out += jump * (0.05 + 0.15 * a);
            lift = jump * 0.12 * b;
          }
          if (ring > 0.01 && o.fin === 0)
            out += ring * 0.07 * sin(long(o.x, o.y - 0.7, 0) * 11 - poked * 24) * sat(poked * 8);
          if (pop > 0.01) {
            out +=
              pop * (face ? 0.02 + 0.05 * a * b : 0.03 + 0.15 * a * a * b + (loose ? 0.08 * b : 0));
            lift += pop * 0.05 * c;
          }
        } else if (o.under === HEART) r *= 1 - 0.55 * settle;
        const swell = 1 + 0.012 * s.breath;
        let x = mix(o.x * swell + nx * out, o.sx, settle);
        let y =
          o.y * swell + ny * out + lift + o.fin * (0.07 * bell + 0.035 * s.wait + 0.03 * s.typing);
        y = mix(y, o.sy, settle);
        let z = mix(o.z * swell + nz * out, o.sz, settle);

        // Light in the space of the reader. The rim keeps his outline on black.
        const vy = ny * cp + (nz * cy - nx * zy) * zp;
        const sun = max(0, -0.42 * (nx * cy + nz * zy) + 0.66 * vy + 0.62 * front) * o.sun;
        let shade = o.ao * (0.16 + 0.12 * vy + 0.72 * sun + 0.34 * (1 - sat(front)) ** 3);
        if (skin) {
          shade += (a - 0.5) * 0.12 + 0.045 * gust + o.eye * 0.5 * (1 - s.blink);
          shade +=
            s.send * 0.22 * max(0, sin(o.y * 7 - s.flow * 2.4)) +
            bell * 0.3 * max(0, sin(o.y * 6 + rung * 16));
        } else shade = 0.1 + 0.65 * shade;
        if (stream > 0) {
          // Two arms rise from the field round the head and go in at the crest.
          const t = (b * 7.3 + c + s.flow * 0.085) % 1;
          const turn = t * TAU * 1.6 + (a < 0.5 ? 0 : PI) + s.flow * 0.35 + (c - 0.5) * 0.35;
          const wide = mix(1.12, 0.05, ease(t * 1.15 - 0.15)) + (a % 0.1) * 1.8 - 0.09;
          x = mix(x, cos(turn) * wide, stream);
          z = mix(z, sin(turn) * wide * 0.85, stream);
          y = mix(y, 0.12 + 1.72 * t ** 0.9 + (c - 0.5) * 0.16 - 0.16 * sin(turn) * wide, stream);
          r *= mix(1, min(1, t * 9, (1 - t) * 9) * (1 + 1.1 * b), stream);
          // His eyes stay clear.
          if (z > 0.2 && abs(x) < 0.42) r *= 1 - 0.9 * stream * exp(-(((y - 0.75) / 0.13) ** 4));
          if (stream > 0.5 && c > 0.45) row = SPARK;
          shade = mix(shade, 0.3 + 0.4 * a, stream);
        }
        if (s.arrive < 1) {
          // They rise from the field in a loose twist and find their places, the low ones first.
          const here = ease((s.arrive - 0.34 * (0.6 * sat(o.y / 1.7) + 0.4 * a)) / 0.62);
          const turn = (1 - here) * (2.2 + 1.6 * b);
          const wide = 1 + (1 - here) * 0.7 * (c - 0.35);
          const sx0 = (x * cos(turn) - z * sin(turn)) * wide;
          z = (z * cos(turn) + x * sin(turn)) * wide;
          x = sx0;
          y = mix(-0.75 - 0.5 * b, y, here);
          r *= skin ? mix(0.55, 1, here) : ease(here * 2.5 - 1.5);
          // Out of nothing, not from behind an edge.
          r *= mix(ease((y + 0.18) / 0.7), 1, here ** 3);
          if (r < 0.002) continue;
        }
        place(x, y, z, r, skin ? a * a : 0, row, shade);
      }

      // The eyes: a line for a blink, an arc for a smile.
      const smile = ease(s.sent);
      const doze = ease(nap);
      const lit = ease((s.arrive - 0.78) / 0.2);
      for (let i = 0; i < EYE_BEADS * 2 && lit > 0; i++) {
        const side = i < EYE_BEADS ? -1 : 1;
        const n = i % EYE_BEADS;
        const v = (n % 7) / 3 - 1;
        const u = (((((n / 7) | 0) + (n % 2) * 0.5) / 9.5) * 2 - 1) * (1 - 0.28 * v * v);
        const gx = u * 0.132;
        const open = v * (0.07 + 0.008 * s.typing + 0.015 * bell) * (1 - 0.25 * u ** 4) + gx * 0.11;
        const line = v * 0.01 - 0.012 + gx * gx * 1.2;
        const arc = 0.045 - u * u * 0.085 + v * 0.022;
        const x = side * (0.215 + gx) + s.lookX * 0.022;
        const y = 0.745 + s.lookY * 0.02 + mix(mix(open, line, s.blink), arc, smile);
        // The bright heart of the eye goes where he looks.
        const q = (side * u - s.lookX * 0.75) ** 2 + (v * 0.6 - s.lookY * 0.5) ** 2;
        const light = 0.36 + 0.6 * exp(-q * 2.4) + 0.05 * sin(s.time * 2 + i * 1.9) + 0.25 * s.send;
        place(
          x * mix(1, 1.12, doze),
          y * mix(1, 0.44, doze),
          mix(0.47 - x * x * 0.1, 0.56, doze),
          0.0195 * lit,
          0,
          EYE,
          mix(mix(light, 0.75, smile), 0.35, doze),
        );
      }

      // A small ball of amber beads beside the crest: something waits.
      const orb = s.wait * (1 - s.send);
      for (let i = 0; i < ORB_BEADS && orb > 0.02; i++) {
        const v = 1 - (2 * i + 1) / ORB_BEADS;
        const h = sqrt(1 - v * v);
        const t = i * 2.4 + s.time * 0.9;
        const R = 0.07 * (1 + 0.5 * bell) + (1 - orb) * 0.2;
        const y = 1.66 + 0.02 * sin(s.time * 1.9) - 0.3 * s.hop + v * R;
        place(
          cos(t) * h * R - 0.45,
          y,
          0.12 + sin(t) * h * R,
          0.0175 * orb,
          0.6,
          AMBER,
          0.45 + 0.3 * v + 0.3 * sin(t) * h,
        );
      }

      for (let i = 0; i < 256; i++) starts[i + 1]! += starts[i]!;
      for (let i = 0; i < drawn; i++) {
        const at = starts[depth[i]!]!++ * 4;
        for (let k = 0; k < 4; k++) balls[at + k] = spot[i * 4 + k]!;
      }
      return { count: drawn, balls };
    };
  },
} satisfies OptimusBlob;
