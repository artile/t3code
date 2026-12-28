import type { OptimusBlob } from "../blob";

export default {
  id: "ink",
  name: "Чорнило",
  glsl: `
// A print from two plates. ink() gives the coverage of one of them; where both lie he is near black.
bool red;
float v, sil;
vec2 q0;

float ht(float tone) {
  tone = sat(tone);
  float pitch = .04;
  vec2 g = rot(red ? 1.31 : .52) * q0 / pitch;
  float d = cover((length(fract(g) - .5) - sqrt(tone) * .68) * pitch) * step(.004, tone);
  return mix(d, tone, smoothstep(.25, .6, uPx / pitch));
}
/** Fill of a part: main plate solid with light dots cut out, the other plate prints the shade. */
float fill(bool main, float hi, float sh) { return main ? 1. - ht(hi) : ht(sh); }
float line(vec2 p) {
  vec2 n = normalize(p - vec2(0., .7) + 1e-4);
  return .022 + .015 * dot(n, vec2(.55, -.83)) + .012 * (noise(p * 4. + uTime * .5) - .5);
}
void layer(float d, float w, float f) {
  v = mix(v, 1., cover(d - w)); v = mix(v, f, cover(d)); sil = min(sil, d - w);
}
/** A brush stroke over a, b, c; the radius goes ra, rb, rc. */
float brush(vec2 p, vec2 a, vec2 b, vec2 c, vec3 r) {
  vec2 ab = b - a, k = a - 2. * b + c, ac = c - a;
  float t = sat(dot(p - a, ac) / dot(ac, ac));
  for (int i = 0; i < 3; i++) {
    vec2 e = a + (2. * ab + k * t) * t - p, d1 = 2. * (ab + k * t);
    t = sat(t - dot(e, d1) / max(dot(d1, d1) + 2. * dot(e, k), .02));
  }
  float s = 1. - t;
  return length(a + (2. * ab + k * t) * t - p) - (s * s * r.x + 2. * s * t * r.y + t * t * r.z);
}
float drop(vec2 p, vec2 c, float r) { return length(p - c) - r; }

/** His eye. x grows outwards. A round eye under a straight brow. */
float eye(vec2 e) {
  float wide = .3 * uPing + .15 * uTyping + .25 * uSend + .12 * uKey + .12 * uWait;
  float open = 1. - uBlink, joy = smoothstep(0., 1., uSent), giggle = smoothstep(.1, .5, uPoke) * (1. - joy);
  vec2 r = vec2(.15, .135 * (1. + .5 * wide)), g = vec2(e.x, e.y / mix(.1, 1., open));
  float d = (length(g / r) - 1.) * .135 * mix(.25, 1., open);
  d = smax(d, dot(e - vec2(0., .078 + .1 * wide), normalize(vec2(-.17 + .17 * wide, 1.))), .05);
  d = mix(d, brush(e, vec2(-.14, .01), vec2(0., -.08), vec2(.14, .02), vec3(.014, .034, .014)), smoothstep(.7, 1., uBlink));
  d = mix(d, brush(e, vec2(-.14, -.05), vec2(0., .18), vec2(.14, -.05), vec3(.02, .052, .02)), joy);
  if (giggle > 0.) d = mix(d, min(brush(e, vec2(.12, .1), vec2(.0, .05), vec2(-.1, .0), vec3(.014, .036, .026)),
    brush(e, vec2(.12, -.1), vec2(.0, -.05), vec2(-.1, .0), vec3(.014, .036, .026))), giggle);
  return d;
}

/** Floor space to head space. */
vec2 head(vec2 p) {
  p.y -= uHop;
  float sy = (1. - uSquash * .8) * mix(.72, 1., uAwake);
  p.y /= sy; p.x *= mix(sy, 1., .4);
  float h = sat(p.y / 1.6);
  p.x -= (uDragX * .1 + uLookX * .04) * h * h;
  return p;
}
vec2 face;

float ink(vec2 w) {
  v = 0.; sil = 1e3;
  vec2 p = head(w);
  p += .014 * (vec2(noise(p * 3. + uTime * .35), noise(p * 3. + 9. - uTime * .35)) - .5);
  q0 = p;
  float T = uLookX, s = p.x < 0. ? -1. : 1., lw = line(p), up = uSend, slack = 1. - uAwake, joy = uSent;
  bool blue = !red;
  vec2 m = vec2(abs(p.x), p.y);

  // Each part is worked out only near its place.
  // Fins: two brush strokes with a slanted end. The red ink climbs into them while the message goes out.
  if (m.x > .4) {
    vec2 f = vec2(m.x + s * T * .05, p.y);
    float lift = .015 * uBreath + .1 * up + .07 * uPing + .05 * uTyping + .03 * uKey + .04 * joy - .07 * uDragY + (s < 0. ? .05 * uWait : 0.);
    float lean = -s * uDragX * .1;
    vec2 mid = mix(vec2(.72, 1.), vec2(.9, .9), slack), tip = mix(vec2(.79 + lean, 1.62 + lift), vec2(.98, .42), slack);
    float fin = brush(f, vec2(.62, .5), mid, tip, vec3(.1, .15, .085));
    fin = smax(fin, dot(f - vec2(.79 + lean, 1.45 + lift + slack), normalize(vec2(-.62, 1.))), .07);
    float level = mix(.35, 1.8, up) + .035 * sin(p.x * 20. + uFlow * 5.);
    float R = cover(p.y - level) * smoothstep(0., .1, up);
    float fh = smoothstep(.0, .2, .84 - f.x + s * -.06) * smoothstep(.95, 1.45, p.y) * .24, fs = (1. - smoothstep(.7, 1.2, p.y)) * .42;
    layer(fin, lw, mix(fill(blue, fh, fs), fill(red, fh, fs), R));
  }

  // The helmet runs down into a puddle, the puddle into drips.
  float dome = smin((length((p - vec2(0., .8)) / vec2(.63, .58)) - 1.) * .58, sdBox(p - vec2(0., .42), vec2(.57, .36), .24), .2);
  float helm = dome;
  if (w.y < .7) {
    float pool = sdBox(w - vec2(0., .035), vec2(.8 - .16 * up + .22 * slack - uHop * .5, .035), .035);
    for (int i = 0; i < 4; i++) {
      float a = float(i), x = -.62 + a * .4 + .1 * hash11(a + 3.), l = .5 + .5 * sin(uTime * (.5 + .13 * a) + a * 2.1);
      l = (-.002 + .062 * l * l) * (1. - .8 * up) + .015 * uKey;
      pool = smin(pool, sdSegment(w, vec2(x, .03), vec2(x, -l)) - .032, .08);
    }
    // The splash crown of the puddle, and the neck of ink that holds him until it tears.
    if (uKey + uHop > .01) {
      float k = sat(sin(PI * uKey) * .6 + uHop * 4.);
      vec2 a = vec2(m.x, w.y);
      float reach = .74 - uHop * .5;
      float crown = brush(a, vec2(reach - .12, .04), vec2(reach + .06 * k, .06 + .06 * k), vec2(reach + .17 * k, .04 + .22 * k), vec3(.05, .035, .024));
      crown = smin(crown, brush(a, vec2(.3, .03), vec2(.36, .05), vec2(.36 + .1 * k, .03 + uHop * .6), vec3(.05, .03, .02)), .06);
      pool = smin(pool, crown, .07);
      pool = min(pool, drop(a, vec2(reach + .27 * k, .04 + .36 * k), .042 * k));
      float t = 2. * sat(w.y / max(uHop, .001)) - 1., waist = mix(.56, .17 - .75 * uHop + .3 * t * t, sat(uHop * 7.));
      pool = smin(pool, smax(a.x - waist, abs(w.y - uHop * .5) - uHop * .5 - .04, .06), .06);
    }
    helm = smin(dome, pool, mix(.3, .12, sat(uHop * 6.)));
  }
  float hi = 1. - smoothstep(.0, .42, length((p - vec2(-.34, 1.06)) / vec2(.8, .9)));
  float sh = smoothstep(.72, 1.2, length((p - vec2(-.16, .9)) / vec2(.72, .78))) * smoothstep(.12, .4, p.y);
  // The shine: one stroke of bare paper and its dot.
  float shine = 1.;
  if (p.x < .0 && p.y > .7) shine = min(brush(p, vec2(-.49, .95), vec2(-.45, 1.13), vec2(-.29, 1.24), vec3(.012, .036, .02)), drop(p, vec2(-.51, .85), .021));
  hi = (hi * (.5 + .05 * uBreath) + (.05 * uTyping + .3 * up) * (.55 + .45 * sin(p.y * 9. - uFlow * 5.)) * (1. - sh)) * smoothstep(.0, .06, shine);
  layer(helm, lw, fill(blue, hi, sh * .6));
  v = mix(v, 0., cover(shine));

  // Ear pods.
  vec2 o = m - vec2(.65 + (s * T < 0. ? -.07 : .02) * abs(T), .68);
  if (m.x > .4 && abs(o.y) < .3) {
    float pod = (length(o / vec2(.125, .175)) - 1.) * .125;
    layer(pod, lw, fill(red, 0., smoothstep(.0, .2, dot(o, vec2(s * .7, -.7)) + .03) * .5));
    v = mix(v, 0., cover(brush(o, vec2(-.055 * s, .0), vec2(-.06 * s, .09), vec2(.0, .1), vec3(.006, .02, .01))));
  }

  // Crest: a drop with two points. The joy opens it to a crown.
  vec2 c = p - vec2(.07 * T, .02 * uLookY);
  if (abs(c.x) < .65 && c.y > .7) {
    float sway = -uDragX * .14 + .03 * sin(uTime * 1.3), top = 1.6 + .05 * up + .05 * uPing - .05 * uDragY - .2 * slack;
    float crest = brush(c, vec2(0., .86), vec2(0., 1.2), vec2(.0, 1.3), vec3(.035, .16, .17));
    crest = smin(crest, brush(c, vec2(0., 1.25), vec2(-.02, 1.45), vec2(.05 + sway + .16 * slack, top), vec3(.17, .08, .024)), .05);
    if (joy > .01) for (int i = 1; i < 3; i++) {
      float a = float(i) * .56, l = (.4 - .05 * float(i) + .025 * sin(uTime * 7. + a * 5.)) * joy;
      vec2 u = vec2(abs(c.x), c.y - 1.2), dir = vec2(sin(a), cos(a));
      crest = smin(crest, brush(u, vec2(0.), dir * l * .6 + vec2(0., -.05 * a), dir * l * 1.08, vec3(.13, .042, .03)), .045);
      crest = min(crest, drop(u, dir * (l * 1.1 + .13), .042 * joy));
    }
    layer(crest, lw, fill(red, 0., smoothstep(-.02, .2, c.x + (1.25 - c.y) * .15) * (1. - smoothstep(1.3, 1.5, c.y + c.x * .6)) * .55));
    v = mix(v, 0., cover(brush(c, vec2(-.1, 1.22), vec2(-.1, 1.33), vec2(-.045, 1.43), vec3(.01, .026, .006))));
  }

  // The dark opening, the eyes, the plate.
  vec2 e = p - face;
  float ax = abs(e.x);
  float win = sdBox(vec2(e.x * (1. + .22 * (.5 - e.y)), e.y - .51 - .07 * ax), vec2(.475, .36), .17);
  if (win < uPx) {
    layer(win, 0., 1.);
    if (e.y > .5) v = mix(v, 0., cover(eye(vec2(ax - .225, e.y - .73))));
  }
  vec2 pl = e;
  if (abs(pl.x) < .5 && pl.y < .65 && pl.y > -.05) {
    float px = abs(pl.x), plate = sdBox(vec2(pl.x * (1. + .3 * (.45 - pl.y)), pl.y - .3), vec2(.36, .3), .09);
    plate = smax(smax(plate, dot(vec2(px, pl.y - .6), vec2(.33, .944)), .05), dot(vec2(px, .045 - pl.y), vec2(.26, .966)), .05);
    float cheek = 1. - smoothstep(.0, .1, length((vec2(px, pl.y) - vec2(.26, .4)) / vec2(1.2, .8)));
    // Two flat faces meet on the middle line: the left in light, the right in dots.
    float ps = cover(-pl.x - .012 * uLookX) * mix(.09, .36, (1. - smoothstep(.1, .55, pl.y - pl.x * .3))) * smoothstep(.1, .16, length((vec2(px, pl.y) - vec2(.26, .4)) / vec2(1.2, .8)));
    float hit = red ? ht(cheek * (.3 + .35 * joy + .35 * uPoke)) : ht(ps);
    v = mix(v, hit, cover(plate));
    float grin = .09 * joy + .05 * uPoke;
    vec2 g = vec2(px, pl.y - .27 * px + grin * .8);
    float vent = min(brush(g, vec2(0., .275), vec2(.13, .275 - grin * .6), vec2(.225, .275 + grin), vec3(.018, .019, .008)),
      brush(g, vec2(0., .185), vec2(.09, .185 - grin * .6), vec2(.165, .185 + grin), vec3(.017, .018, .008)));
    v = mix(v, 1., cover(vent));
  }

  // A card waits: a drop with a sign hangs beside him.
  if (uWait > .01 && w.x < -.85) {
    vec2 n = w - vec2(-1.14, 1.2 + .02 * sin(uTime * 2.2) + .1 * uPing);
    n = rot(-.35) * n / max(uWait, .05);
    float bead = smin(drop(n, vec2(0.), .13), brush(n, vec2(0., -.06), vec2(0., -.14), vec2(.01, -.2), vec3(.07, .03, .012)), .05) * uWait;
    layer(bead, .024, fill(red, 0., smoothstep(.03, .16, n.x - n.y * .4) * .4));
    n = rot(.35) * n;
    v = mix(v, 0., cover(min(brush(n, vec2(0., .065), vec2(0., .03), vec2(0., -.01), vec3(.02, .016, .01)), drop(n, vec2(0., -.05), .018)) * uWait));
  }
  return v;
}

vec4 blob(vec2 p) {
  if (abs(p.x) > 1.42) return vec4(0.);
  float shade = exp(-pow(length((p - vec2(0., -.01)) / vec2(.76, .05)), 2.)) * (1. - uHop * 1.8);
  vec4 col = vec4(0., 0., 0., 1.) * .3 * shade;
  face = vec2(.1 * uLookX, .045 * uLookY);
  vec2 slip = vec2(.012, -.008) + .012 * vec2(uDragX, uDragY) + .012 * uKey * vec2(-1., 1.);
  red = false; float b = ink(p), edge = sil, r = 0.;
  if (edge > .12) return col;
  red = true;
  // The red plate also prints a wide shade beside him, down and to the right.
  if (edge > -uPx) { ink(p - vec2(.036, -.032)); r = cover(sil) * (1. - cover(edge)); }
  float ghost = sil;
  r = max(r, ink(p - slip)); edge = min(min(edge, sil), ghost);
  float fine = 1. - smoothstep(.006, .02, uPx);
  float solo = abs(r - b);
  vec2 k = rot(.7) * q0 * 95.;
  float speck = fine * solo * .4 * smoothstep(.9, 1.02, noise(k) * .8 + noise(k * 2.1) * .3);
  r *= 1. - speck; b *= 1. - speck;
  vec3 c = mix(mix(hex(0xfcf5e8), hex(0xff3a24), r), mix(hex(0x1a4dfa), hex(0x130c38), r), b);
  vec2 e = head(p) - face;
  if (abs(e.x) < .45 && abs(e.y - .72) < .2) {
    float sx = sign(e.x), ey = eye(vec2(abs(e.x) - .225, e.y - .73));
    vec2 at = vec2(e.x - sx * .218 - .055 * uLookX, e.y - .712 - .04 * uLookY);
    float iris = max(drop(at, vec2(0.), .082 + .012 * uSend), -drop(at, vec2(-.026, .03), .022));
    c = mix(c, hex(0x22c8ff), cover(max(iris, ey + .012)) * (1. - smoothstep(.6, 1., uSent)) * (1. - smoothstep(.6, 1., uBlink)));
  }
  return over(col, pow(c, vec3(1. / 2.2)), cover(edge - .03));
}
`,
} satisfies OptimusBlob;
