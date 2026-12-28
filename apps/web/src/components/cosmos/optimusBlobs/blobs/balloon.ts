import type { OptimusBlob } from "../blob";

export default {
  id: "balloon",
  name: "Кулька",
  march: true,
  glsl: `
#define HELMET 0
#define CHEEK 1
#define PLATE 2
#define VISOR 3
#define BROW 4
#define CREST 5
#define EAR 6
#define FIN 7
#define VALVE 8
/** The panel that map() met. */
int part;
/** How loose the foil is, 0 = tight as a drum, and how thick the pillows are. */
float slack, fat;
/** The fins trail and droop. */
vec2 finBend;

/** Depth inside a half plane: n points out, c is its distance from the middle. */
float side(vec2 q, vec2 n, float c) { return c - dot(q, normalize(n)); }

/** How deep q lies inside the outline of a panel; under 0 outside. q.x is mirrored. */
float shape(int i, vec2 q) {
  if (i == HELMET) return -sdBox(q - vec2(0., .9), vec2(.64, .58), .44);
  if (i == CHEEK) { q -= vec2(.48, .49);
    return smin(smin(side(q, vec2(1., .06), .18), side(q, vec2(-1., -.2), .15), .08),
      smin(side(q, vec2(-.1, 1.), .27), side(q, vec2(.42, -1.), .27), .08), .1); }
  if (i == PLATE) { q -= vec2(0., .46);
    float f = smin(smin(side(q, vec2(1., -.12), .31), side(q, vec2(.3, 1.), .25), .1), side(q, vec2(.3, -1.), .27), .12);
    // Two short welds, his mouth guard.
    return min(f, .012 + min(sdSegment(q, vec2(0., .045), vec2(.13, .035)), sdSegment(q, vec2(0., -.065), vec2(.11, -.075)))); }
  if (i == VISOR) return -sdBox(q - vec2(0., .83), vec2(.56, .17), .13);
  if (i == BROW) { q -= vec2(.33, 1.1);
    return smin(smin(side(q, vec2(1., .3), .27), side(q, vec2(-1., .1), .3), .1),
      smin(side(q, vec2(.35, 1.), .15), side(q, vec2(.13, -1.), .125), .08), .1); }
  if (i == CREST) { q -= vec2(0., 1.27);
    return smin(smin(side(q, vec2(1., .1), .15), side(q, vec2(1., -.62), .235), .1), side(q, vec2(.45, 1.), .31), .1); }
  if (i == EAR) return .15 - length(q - vec2(.7, .8));
  if (i == FIN) { q -= vec2(.75, 1.2);
    return smin(smin(side(q, vec2(1., .06), .12), side(q, vec2(-1., .1), .12), .06), smin(side(q, vec2(-.5, 1.), .38), side(q, vec2(0., -1.), .42), .06), .08); }
  q -= vec2(0., .13);
  return smin(side(q, vec2(1., .28), .062), min(side(q, vec2(0., 1.), .12), side(q, vec2(0., -1.), .1)), .03);
}

/** A pillow of two sheets, welded at depth 0: a lens on a flat hem. D = reach of the curve, A = height. */
float puff(float f, float z, float D, float A) {
  A *= fat;
  vec2 u = vec2(max(D - f, 0.), abs(z) + .3 * A), r = vec2(D * 1.028, A * 1.3);
  float a = length(u / r), b = length(u / (r * r));
  float body = a * (a - 1.) / max(b, 1e-3);
  vec2 h = vec2(-f - .02, abs(z) - .003);
  return smin(body, length(max(h, 0.)) + min(max(h.x, h.y), 0.), .034);
}
void put(inout float d, float e, int i) { if (e < d) { d = e; part = i; } }

// Asleep, one ear hangs lower than the other.
vec3 finSpace(vec3 q, float s) { float h = max(q.y - .85, 0.); h *= h * (1. - .9 * s * smoothstep(1.2, 2.1, slack)); q.x -= finBend.x * h; q.y += finBend.y * h; return q; }
float map(vec3 p) {
  vec3 q = vec3(sqrt(p.x * p.x + .0009), p.yz);
  float wrap = q.x * q.x, out_ = (fat - 1.) * .36, back = max(q.y - 1., 0.);
  part = HELMET;
  float d = puff(shape(HELMET, q.xy), q.z, .48, .4);
  // A group is skipped when its box is farther than what we have.
  if (q.y - .78 < d) {
    put(d, puff(shape(CHEEK, q.xy), q.z - .28 + wrap * .25, .15, .16), CHEEK);
    put(d, puff(shape(PLATE, q.xy), q.z - .36 + wrap * .5, .2, .2), PLATE);
    if (q.y - .26 < d) put(d, puff(shape(VALVE, q.xy), q.z - .02, .06, .035), VALVE);
  }
  if (.63 - q.y < d && q.x - .68 < d) {
    put(d, puff(shape(VISOR, q.xy), q.z - .4 - out_ + wrap * .45, .14, .07), VISOR);
    put(d, puff(shape(BROW, q.xy), q.z - .43 - out_ + wrap * .5 + back * .4, .14, .15), BROW);
    put(d, puff(shape(CREST, q.xy), q.z - .5 - out_ + back * .5, .13, .15), CREST);
  }
  if (max(.53 - q.x, .62 - q.y) < d) {
    vec3 g = finSpace(q, sign(p.x));
    put(d, puff(shape(FIN, g.xy), g.z, .12, .12), FIN);
    put(d, puff(shape(EAR, q.xy), q.z - .15, .15, .15), EAR);
  }
  return d;
}

/** Folds that start at the weld and run in: noise at the nearest point of the seam. f = depth, g = its change over h. */
float folds(int i, vec2 q, float f, vec2 g, float h) {
  // Folds die out where two seams are equally near.
  float one = length(g) / h; g /= max(length(g), 1e-5);
  vec2 foot = q - g * f + float(i) * 3.7;
  float where = .35 + noise(foot * 5.);
  float fine = 1. - abs(2. * noise(foot * 40.) - 1.), wide = 1. - abs(2. * noise(foot * 21. + 9.) - 1.);
  float deep = max(f, 0.);
  float w = fine * .007 * sat(.006 / uPx) * exp(-deep / .035) + wide * .020 * where * exp(-deep / (.05 + .05 * where));
  // The big helmet has room for long ones.
  if (i == HELMET || i == BROW) { float l = 1. - abs(2. * noise(foot * 11. + 4.) - 1.); w += .034 * l * l * where * smoothstep(0., .05, f) * exp(-deep / .16); }
  return w * slack * smoothstep(.15, .75, one) * mix(.2, 1., smoothstep(-.012, .012, f)) + .006 * (noise(q * 9. + float(i)) - .5) * (.4 + slack);
}

/** The studio that the foil mirrors. */
float box(vec3 r, vec3 l, vec2 size, float soft) {
  float f = dot(r, l); if (f <= 0.) return 0.;
  vec3 x = normalize(cross(vec3(0, 1, 0), l)), y = cross(l, x);
  return smoothstep(soft, -soft, sdBox(vec2(dot(r, x), dot(r, y)) / f, size, .1));
}
vec3 studio(vec3 r) {
  // A sharp horizon is what makes a mirror of it.
  vec3 sky = mix(vec3(1., 1.05, 1.15), vec3(.13, .16, .26), smoothstep(0., .6, r.y));
  vec3 ground = mix(vec3(.03, .035, .06), vec3(.62, .6, .64), smoothstep(-.05, -.85, r.y));
  vec3 c = mix(ground, sky, smoothstep(-.03, .05, r.y + .03 * r.x));
  c += vec3(4.2, 4.1, 3.9) * box(r, normalize(vec3(-.62, .7, .55)), vec2(.42, .3), .05 + uPx * 5.);
  c += vec3(2.6, 2.7, 2.9) * box(r, normalize(vec3(.5, .95, .1)), vec2(.7, .13), .05);
  c += vec3(1.6, 1.9, 2.4) * box(r, normalize(vec3(.95, .25, .5)), vec2(.12, .7), .06);
  c += vec3(.9, 1.1, 1.5) * smoothstep(.1, -.75, r.z);
  return c;
}
vec3 foil(int i) {
  return i == PLATE || i == EAR ? vec3(.78, .81, .87) : i == CHEEK || i == FIN ? vec3(.92, .016, .02)
    : i == VISOR ? vec3(.02, .035, .10) : i == CREST ? vec3(.07, .30, 1.) : vec3(.018, .10, .92);
}

/** The first hit, and before it the closest near miss (tn, cn = its coverage): clean edges inside the head too. */
float reach(vec3 ro, vec3 rd, float t0, float t1, out float tn, out float cn) {
  float t = t0, was = 1e3, wasT = t0, px = uPx * 1.1;
  tn = -1.; cn = 0.;
  for (int i = 0; i < 44; i++) {
    float d = map(ro + rd * t);
    if (d < .002) return t;
    if (d > was && was < px && 1. - was / px > cn) { cn = 1. - was / px; tn = wasT; }
    was = d; wasT = t;
    t += d * .95;
    if (t > t1) break;
  }
  return -1.;
}

/** around = open space, how clear the mirror is, and the panel in it; kept for the next ray when z >= 0. */
vec3 shade(vec3 pos, vec3 r, mat3 M, inout vec3 around) {
  vec3 n = normalAt(pos, max(.0015, uPx * .8));
  int m = part;
  float s = sign(pos.x);
  vec3 q = vec3(sqrt(pos.x * pos.x + .0009), pos.yz);
  if (m == FIN) q = finSpace(q, s);
  // Folds bend the light only.
  float h = max(.0035, uPx * .8);
  vec2 e = vec2(h, 0.);
  float a = shape(m, q.xy), b = shape(m, q.xy + e.xy), c0 = shape(m, q.xy + e.yx), bc = shape(m, q.xy + h);
  float w0 = folds(m, q.xy, a, vec2(b, c0) - a, h);
  vec2 slope = (vec2(folds(m, q.xy + e.xy, b, vec2(shape(m, q.xy + 2. * e.xy), bc) - b, h),
    folds(m, q.xy + e.yx, c0, vec2(bc, shape(m, q.xy + 2. * e.yx)) - c0, h)) - w0) / h;
  n = normalize(n - vec3(slope.x * s, slope.y, 0.));
  if (dot(n, r) > -.02) n = normalize(n - r * (dot(n, r) + .02));
  vec3 mir = reflect(r, n);
  if (around.z < 0.) {
    // What he mirrors of himself.
    float near = 1., k = .035, ao = 0.; int seen = m;
    for (int i = 0; i < 5; i++) { float d = map(pos + n * .012 + mir * k); if (d / k < near) { near = d / k; seen = part; } k += clamp(d, .03, .25); }
    for (float a = .03; a < .3; a *= 2.4) ao += (a - map(pos + n * a)) * (.16 / (a + .08));
    around = vec3(sat(1. - 1.9 * ao), smoothstep(0., .28, near), float(seen));
  }
  vec3 world = mir * M, nw = n * M, base = foil(m);
  float ao = around.x, fres = pow(1. - sat(-dot(n, r)), 5.);
  vec3 light = mix(foil(int(around.z + .5)) * (.12 + .5 * sat(nw.y + .4)), studio(world), around.y);
  vec3 c = light * mix(base, vec3(1.), fres * .6 + .03) * mix(.4, 1., ao);
  c += base * (.08 + .34 * sat(dot(nw, normalize(vec3(-.5, .7, .6))))) * ao;
  if (m == EAR) c += vec3(.1, .6, 1.) * uWait * (1.1 + .7 * sin(uTime * 2.6)) * smoothstep(.15, .02, length(q.xy - vec2(.7, .8)));
  float nap = 1. - uAwake;
  if (m == VISOR) {
    vec2 e = vec2(q.x - .265 - uLookX * .035 * s, q.y - .825 - uLookY * .03);
    e.y += e.x * mix(.12, .25, nap) - e.x * e.x * 2.6 * nap;
    float d = sdEye(e, vec2(.14, .09), uBlink, max(uSent, sat(uPoke * 2.5)));
    vec3 glow = mix(vec3(.12, .62, 1.), vec3(.8, .97, 1.), smoothstep(.015, -.045, d - e.y * .3));
    c = mix(c, glow * mix(2.6 + uSend, .8, nap) + c * .3, sat(.5 - d / uPx)) + vec3(.04, .36, .9) * (.55 + .6 * uSend) * exp(-max(d, 0.) * 22.) * (1. - .8 * uBlink);
  }
  return tone(c);
}

/** A curled ribbon from the valve, over the edge of the field. */
vec4 ribbon(vec4 col, vec2 p, vec2 top) {
  float len = top.y + .175, u = (top.y - p.y) / len, turns = 4.6;
  if (u < 0. || u > 1.) return col;
  float axis = mix(top.x, .13 + .02 * sin(uTime * .9), smoothstep(0., .8, u)) + .03 * sin(u * 5. + uTime * .8) * u;
  float a = mix(.006, .05, smoothstep(.05, .75, u)), x = (p.x - axis) / a;
  float half_ = mix(.6 * len / turns, .016, smoothstep(.0, .3, u)) * smoothstep(1., .86, u);
  float phase = u * turns * TAU - uTime * .5, turn = acos(clamp(x, -1., 1.));
  for (int i = 0; i < 2; i++) {
    float g = i == 0 ? -turn : turn;
    float dy = (fract((g - phase) / TAU + .5) - .5) * len / turns;
    float lit = i == 0 ? .28 : .55 + .9 * pow(sat(sin(turn + .5)), 6.);
    col = over(col, tone(vec3(.95, .05, .04) * lit + (i == 0 ? 0. : .25 * pow(sat(sin(turn + .5)), 30.))), cover(abs(dy) - half_) * cover((abs(x) - 1.) * a - .003));
  }
  return col;
}

vec4 blob(vec2 p) {
  float gas = .45 + .16 * uBreath + .5 * uKey + .9 * uSend + .35 * uSent + .3 * uPing;
  float nap = 1. - uAwake;
  slack = mix(2.1, clamp(1.15 - .8 * gas, .05, 1.2), uAwake);
  fat = mix(.62, .93 + .16 * min(gas, 1.5), uAwake);
  finBend = vec2(.3 * nap - .05 * uDragX, .4 * nap - .06 * max(uPing, uWait * .5) + .05 * uDragY);

  float lift = .07 + uHop * .75 + .025 * sin(uTime * 1.15) * uAwake;
  vec4 col = vec4(0., 0., 0., 1.) * mix(.2, .32, nap) * exp(-pow(length((p - vec2(0., -.01)) / vec2(.6 + lift * .5, .05)), 2.)) * (1. - uHop * 1.6);
  if (abs(p.x) > 1.2) return col;

  vec3 ro, rd; camera(p, ro, rd);
  // His own space. He hangs on the ribbon, so he sways about its foot.
  float sway = (.035 * sin(uTime * .8) + .07 * uDragX + .05 * uPoke * sin(uTime * 34.)) * uAwake + .1 * nap;
  float turn = uLookX * .42 + uSent * .5 * sin(uTime * 4.4), nod = -uLookY * .2 + .08 * nap;
  mat3 R = mat3(cos(sway), -sin(sway), 0., sin(sway), cos(sway), 0., 0., 0., 1.);
  mat3 Y = mat3(cos(turn), 0., sin(turn), 0., 1., 0., -sin(turn), 0., cos(turn));
  mat3 X = mat3(1., 0., 0., 0., cos(nod), -sin(nod), 0., sin(nod), cos(nod));
  mat3 M = X * Y * R;
  float grow = .95 + .05 * uSend + .02 * uKey + .008 * uBreath;
  vec3 S = vec3(1. / sqrt(1. - uSquash), 1. - uSquash, 1. / sqrt(1. - uSquash)) * grow;
  vec3 mid = vec3(0., .75, 0.), at = vec3(sway * .8, .77 + lift - .27 * nap, 0.);
  col = ribbon(col, p, (((vec3(0., .06, 0.) - mid) * M) * S + at).xy);

  vec3 o = M * ((ro - at) / S) + mid, r = normalize(M * (rd / S));
  // Two rays in a pixel, for the fine folds; the second starts where the first one ended.
  vec4 sum = vec4(0.);
  vec3 dx = M * vec3(.3, .14, 0.) * uPx;
  vec2 flat_ = (o + r * ((.1 - o.z) / r.z)).xy;
  if (abs(flat_.x) > 1.05 || flat_.y < -.08 || flat_.y > 1.8) return col;
  float t0 = 7.9 / grow - .35, tn, cn;
  vec3 kept = vec3(-1.);
  for (int i = 0; i < 2; i++) {
    vec3 from = i == 0 ? o - dx : o + dx;
    float t = reach(from, r, t0, 9.5, tn, cn);
    vec4 c = t > 0. ? vec4(shade(from + r * t, r, M, kept), 1.) : col;
    if (tn > 0.) { vec3 own = vec3(-1.); c = over(c, shade(from + r * tn, r, M, own), cn); }
    sum += c * .5;
    t0 = t < 0. && tn < 0. ? 9.4 : max(t0, (tn > 0. ? tn : t) - .06);
  }
  return sum;
}
`,
} satisfies OptimusBlob;
