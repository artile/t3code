import type { OptimusBlob } from "../blob";

export default {
  id: "clay",
  name: "Пластилін",
  march: true,
  glsl: `
const int BLUE = 0, RED = 1, GREY = 2, NAVY = 3, EYE = 4, LID = 5, GOLD = 6, WHITE = 7, INK = 8;
int part;
// The part next to it: colours meet softly over one pixel.
int partB;
float gapB;
// Shade needs no small parts.
bool rough = false;
// Distance to the nearest blue and red, for the colour that rubs off at a seam.
float nearBlue, nearRed;
vec3 qHead;

// One pose of the film, set once for each pixel.
float pSy, pBreath, pSmile, pStar, pLid;
vec2 pLook, pGaze;
vec3 pJit, pLump;
mat3 pTurn;

// The hand of the animator: a slow number moves in small steps.
float steps(float x, float s) { return floor(x / s + .5) * s; }

void setPose() {
  float n = mod(floor(uTime * 11.), 97.);
  pJit = hash33(vec3(n, n * 1.7 + 3., 5.)) - .5;
  pLump = vec3(1., 2.4, .6) + pJit * .7 * (1. + uSend);
  pSy = 1. - steps(uSquash, .01);
  pBreath = steps(uBreath, .34);
  pLook = vec2(steps(uLookX, .09), steps(uLookY, .12));
  pGaze = vec2(uLookX, uLookY);
  pSmile = smoothstep(.1, .8, max(uSent, uPoke));
  // At rest the lid hangs a little: calm, not startled.
  pLid = max(uBlink * (1. - .9 * uPing), .17 + .1 * uTyping - .17 * max(uPing, uSend));
  // It pops in too large, then settles.
  pStar = uSent * (1. + .9 * uSent * (1. - uSent));
  float yaw = pLook.x * .44, pitch = pLook.y * .17 + .05 * uPing - .1 * (1. - uAwake);
  float roll = -.025 - pLook.x * .05 + pJit.x * .012 + .1 * uPing - .05 * uSent + .05 * uWait + .07 * (1. - uAwake);
  mat2 a = rot(yaw), b = rot(pitch), c = rot(roll);
  mat3 A = mat3(a[0].x, 0., a[0].y, 0., 1., 0., a[1].x, 0., a[1].y);
  mat3 B = mat3(1., 0., 0., 0., b[0].x, b[0].y, 0., b[1].x, b[1].y);
  mat3 C = mat3(c[0].x, c[0].y, 0., c[1].x, c[1].y, 0., 0., 0., 1.);
  pTurn = C * B * A;
}

float star(vec2 p, float r) {
  float a = mod(atan(p.x, p.y) + PI / 5., TAU / 5.) - PI / 5.;
  p = length(p) * vec2(abs(sin(a)), cos(a));
  vec2 t = vec2(0., r), k = r * .54 * vec2(sin(PI / 5.), cos(PI / 5.)), e = k - t, q = p - t;
  float s = sign(e.x * q.y - e.y * q.x);
  return length(q - e * sat(dot(q, e) / dot(e, e))) * s;
}

vec3 eyeSpace(vec3 p) {
  float s = p.x < 0. ? -1. : 1.;
  p = vec3(p.x * s - .255 - s * pGaze.x * .02, p.y - .76 - .005 * s - pGaze.y * .02, p.z - .5);
  p.xz = rot(.35) * p.xz;
  return p;
}
float crease(vec3 p) { p = eyeSpace(p); return abs(p.y + .06 - p.x * p.x * 3.); }

void take(inout float d, float x, int m) {
  if (x < d) { gapB = d; partB = part; d = x; part = m; }
  else if (x < gapB) { gapB = x; partB = m; }
}

float map(vec3 p) {
  p.y -= uHop;
  p.y /= pSy; p.xz *= sqrt(pSy);
  float side = p.x < 0. ? -1. : 1.;
  float lump = rough ? 0. : .009 * sin(p.x * 9. + pLump.x) * sin(p.y * 8. + pLump.y) * sin(p.z * 7. + pLump.z);

  // Shoulders: one fat red bun, and two mitts over the edge.
  vec3 q = vec3(abs(p.x), p.yz);
  float red = p.y - .5;
  if (red < .2) {
    red = smax(sdEllipsoid(p - vec3(0., .1, -.02), vec3(.74 + .015 * pBreath, .33, .46)), -p.y, .08);
    float tap = uKey * sat(.5 + side * uLookX) * .06;
    vec3 h = q - vec3(.68, .1 + .08 * uSent - tap + (side > 0. ? .015 : 0.), .46);
    h.xy = rot(-.16) * h.xy;
    float mitt = sdEllipsoid(h, vec3(.17, .12, .15));
    // Three rolled fingers hold the edge.
    float at = clamp(floor(h.x / .108 + .5), -1., 1.);
    h.x -= at * .108;
    mitt = smin(mitt, sdCapsule(h, vec3(0., .03, .06), vec3(0., -.075 - .015 * at, .11), .058), .025);
    red = smin(red, mitt, .02);
  }

  // The head.
  p.x -= uDragX * .1 * p.y * p.y;
  p = pTurn * (p - vec3(0., .3, 0.)) + vec3(0., .3 - .012 * pBreath + .05 * (1. - uAwake), 0.);
  p.xz = rot(uSend * .22 * sin(uFlow * 2.2) * (p.y - .8)) * p.xz;
  qHead = p;
  side = p.x < 0. ? -1. : 1.;
  q = vec3(abs(p.x), p.yz);
  float left = side < 0. ? 1. : 0.;
  float puff = .035 * uSend;

  float blue = sdEllipsoid(p - vec3(0., .92, -.02), vec3(.62, .57, .52));
  // A thumb presses in when he is clicked.
  blue = smax(blue, .2 - length(p - vec3(.2, 1.36, .56)) - .2 * (1. - uPoke), .1);
  blue = smin(blue, sdHorn(q, vec3(.55, .86, .2), vec3(.42 + puff, .34, .3), .15, .165 + puff), .04);
  float brow = sdHorn(q, vec3(.12, .93 + .1 * pSmile + .02 * uTyping + .06 * uPing + .05 * uSend, .535), vec3(.48, .92 + .025 * left + .05 * pSmile + .04 * uPing, .37), .066, .088);
  blue = min(blue, brow);

  // Fins and ears are far from the middle; there a rough distance will do.
  float bud = .52 - q.x, tall = 1.;
  vec3 f = vec3(1.);
  if (bud > .1) blue = min(blue, bud);
  else {
    // Fins: rolled, then pressed flat. The left one never came out straight.
    float droop = .16 * (1. - uAwake) - .05 * uPing;
    f = q - vec3(.72, .8, -.02);
    f.x -= (uDragX * side * .1 + droop + .03 * left) * f.y * f.y * 1.6;
    f.xy = rot(-.1 - .05 * left + pJit.y * .02) * f.xy;
    tall = .74 - .06 * left + .06 * uPing - .1 * droop;
    float fin = sdHorn(f * vec3(.72, 1., 1.), vec3(0., .1, 0.), vec3(0., tall, 0.), .125, .075);
    fin = smax(fin, .06 - length(vec2(f.x, f.z - .15) * vec2(.8, 1.)) - .12 * smoothstep(.25, .0, abs(f.y - .42) - .1) + .1, .05);
    blue = min(blue, fin);

    // Ears: two pancakes, one on the other.
    vec3 e = q - vec3(.72, .76, .08);
    e.xz = rot(.7) * e.xz;
    float ear = extrude(length(e.xy * vec2(1., .92)) - .21, e.z, .07, .055);
    red = min(red, ear);
    bud = sdEllipsoid(e - vec3(.0, .01, .09), vec3(.1, .1, .05));
  }

  // Crest: a pressed slab from the brow over the top.
  vec3 c = p - vec3(.012, 1.27, .38);
  c.yz = rot(.42) * c.yz;
  float crest = extrude(sdBox(c.xy * vec2(1. - .5 * c.y, 1.), vec2(.125, .32), .1), c.z, .12, .085);
  red = min(red, crest);

  // The plate over the mouth.
  vec3 g = p - vec3(0., .42, .34);
  float grey = sdBox(vec3(g.x, g.y, g.z + g.x * g.x * .5), vec3(.33 - .16 * sat(-g.y * 2.), .235, .2), .11) - puff * .6;
  float bridge = sdHorn(p, vec3(0., .6, .5), vec3(0., .84, .5), .085, .06);
  grey = smin(grey, bridge, .07);

  if (uSend > .02) {
    // He opens up and the message rolls in, crumb by crumb.
    grey = smax(grey, .125 * uSend - length((p - vec3(0., .385, .6)) * vec3(.9, 1., .6)), .03);
  }
  float navy = sdEllipsoid(p - vec3(0., .76, .16), vec3(.53, .24, .38));

  blue += lump; red -= lump; grey += lump * .6;
  nearBlue = blue; nearRed = red;
  float d = blue; part = partB = BLUE; gapB = 9.;
  take(d, red, RED);
  take(d, bud, BLUE);
  take(d, grey, GREY);
  take(d, navy, NAVY);
  if (uSend > .02) {
    take(d, length(p - vec3(0., .4, .3)) - .16, NAVY);
    for (float i = 0.; i < 3.; i++) {
      float t = fract(uFlow * .42 + i / 3.);
      vec3 a = vec3((i - 1.) * .36 * (1. - t), mix(.0, .38, t) + .1 * sin(PI * t), .8 - .3 * t * t);
      take(d, length(p - a) - .068 * uSend * sat(5. * t) * sat(6. - 6. * t), GOLD);
    }
  }

  // Eyes: flat pale pieces with a white dot, a rolled lid, and arcs for the grin.
  vec3 y = eyeSpace(p);
  if (rough) take(d, sdEllipsoid(y, vec3(.15, .14, .07)), EYE);
  else if (dot(y, y) < .06) {
    float open = 1. + .1 * uPing + .08 * uSend;
    float eye = sdEllipsoid(y, vec3(.15, .14 * open, .07));
    float arc = length(vec2(length(y.xy + vec2(0., .075)) - .115, y.z - .03));
    arc = smax(arc - .04, -y.y - .045, .03);
    float lid = smax(sdEllipsoid(y, vec3(.162, .15 * open, .085)), -y.y + mix(.17, -.17, pLid), .02);
    eye = mix(eye, arc, pSmile);
    take(d, eye, EYE);
    take(d, mix(lid, .2, smoothstep(0., .4, pSmile)), LID);
    float gone = max(smoothstep(.5, .9, pLid), sat(pSmile * 2.5));
    vec3 z = y - vec3(side * .055 * pGaze.x - .018, .01 + .045 * pGaze.y, .055 - .06 * gone);
    take(d, sdEllipsoid(z, vec3(.066, .076, .03)), INK);
    take(d, length(z - vec3(-side * .02, .032, .024)) - .02, WHITE);
  } else d = min(d, max(.03, length(y) - .2));

  if (pStar > .02) {
    vec3 s = p - vec3(.01, 1.36, .56 - .12 * sat(1. - 3. * uSent));
    s.yz = rot(.42) * s.yz;
    s.xy = rot(.2 + pJit.z * .2) * s.xy;
    take(d, extrude(star(s.xy, .2 * pStar), s.z, .06 * pStar, .03 * pStar) - .012 * pStar, GOLD);
  }
  // A crumb of gold on the fin that is next to the list: a card waits.
  if (uWait > .02 && side < 0.) take(d, length(f - vec3(.0, tall + .07, .06)) - .085 * uWait, GOLD);
  return d * .92 * min(pSy, 1.);
}

// The marks of the hands, as a height.
float relief(vec3 p, int m) {
  vec3 o = p + pJit * .02;
  float h = .03 * noise(o * 5.5) + .0045 * noise(p * 34.);
  // Thumbs: each cell may hold one press, with its loop of lines and a low rim.
  for (float j = 0.; j < 2.; j++) {
    vec2 g = p.xy / .36 + p.z * .4 + j * vec2(.5, .43), i = floor(g), r = hash22(i + float(m) * 7. + j * 31.);
    vec2 q = rot(r.x * TAU) * ((fract(g) - .5 - (r - .5) * .1) * .36);
    if (r.y < .4) continue;
    float l = length(q / vec2(.08, .108)), k = smoothstep(1.1, .55, l);
    float ridges = sin((length(q * vec2(1., .5) + vec2(0., .06)) + .006 * sin(p.x * 31. + p.y * 23.)) * TAU / .016);
    h += k * (-.017 + .0007 * ridges * smoothstep(.007, .004, uPx)) + .004 * exp(-pow((l - 1.15) / .2, 2.));
  }
  if (m == GREY) {
    // Lines cut with a stick.
    float a = abs(p.x - .008), y = p.y - .4 - (.35 + .5 * pSmile) * p.x * p.x + .008 * sin(p.x * 11.);
    float cut = min(max(a, p.y - .6), max(abs(abs(y) - .055), .09 - a));
    h -= .03 * smoothstep(.022, .004, cut);
  }
  if (m == LID) h -= .03 * smoothstep(.024, .004, crease(p)) * uBlink;
  return h;
}

vec3 clay(vec3 p, int m) {
  float streak = noise(vec3(p.x * 3., p.y * 9. + 3. * noise(p * 4.), p.z * 3.));
  float bits = noise(p * 21.), smear = noise(vec3(p.x * 9., p.y * 22., p.z * 9.) + 4.);
  vec3 blue = mix(hex(0x0f38ad), hex(0x1f58e0), streak), red = mix(hex(0xb0140d), hex(0xdc2a1c), streak);
  if (m == BLUE) return mix(blue, red, max(smoothstep(.0, .012, .05 * smear - nearRed - .012), smoothstep(.885, .9, bits)));
  if (m == RED) return mix(red, blue, max(smoothstep(.0, .012, .05 * smear - nearBlue - .012), smoothstep(.9, .915, bits)));
  if (m == GREY) return mix(mix(hex(0xa3adbd), hex(0xd3d9e0), streak), blue, .8 * smoothstep(.0, .012, .045 * smear - nearBlue - .014));
  if (m == NAVY) return hex(0x10183a);
  if (m == EYE) return mix(hex(0x8fdcff), hex(0xc4f0ff), streak);
  if (m == LID) return mix(mix(hex(0x3c78f0), hex(0x5b92ff), streak), hex(0x0d1636), .85 * uBlink * smoothstep(.018, .008, crease(p)));
  if (m == GOLD) return mix(hex(0xf5a81c), hex(0xffcf4a), streak);
  return m == INK ? hex(0x0d1636) : hex(0xffffff);
}

float shade(vec3 p, vec3 l) {
  float r = 1., t = .04;
  for (int i = 0; i < 8; i++) {
    float d = map(p + l * t);
    r = min(r, 7. * d / t); t += clamp(d, .05, .3);
    if (r < .01 || t > 1.3) break;
  }
  return smoothstep(0., 1., sat(r));
}

// An edge inside of him is one blended pixel: it does without its own shade.
vec3 light(vec3 pos, vec3 rd, bool full) {
  map(pos);
  int m = part, mB = partB;
  float blend = .5 * sat(1. - gapB / min(uPx * 1.4, .006));
  vec3 q = m == RED && pos.y - uHop < .3 ? pos - vec3(0., uHop, 0.) : qHead;
  vec3 base = clay(q, m);
  float glow = m == EYE ? 1. : 0.;
  if (blend > 0.) { base = mix(sqrt(base), sqrt(clay(q, mB)), blend); base *= base; glow = mix(glow, mB == EYE ? 1. : 0., blend); }
  vec3 n = normalAt(pos, .003), v = -rd, l = normalize(vec3(-.5, .85, .62));
  vec2 k = vec2(1, -1);
  float e = .004;
  vec3 b = (k.xyy * relief(q + k.xyy * e, m) + k.yyx * relief(q + k.yyx * e, m) + k.yxy * relief(q + k.yxy * e, m) + k.xxx * relief(q + k.xxx * e, m)) / (4. * e);
  b = b * pTurn;
  n = normalize(n - (b - n * dot(n, b)) * (m == EYE || m >= WHITE ? .3 : 1.));
  float ao = .75, nl = dot(n, l), sh = .7;
  if (full) {
    rough = true;
    ao = 0.;
    for (float i = 1.; i < 4.; i++) { float h = .032 * i * i; ao += (h - map(pos + n * h)) / i; }
    ao = sat(1. - 2.3 * ao);
    sh = nl > 0. ? shade(pos + n * .012, l) : 0.;
    rough = false;
  }
  float fr = pow(1. - sat(dot(n, v)), 3.);
  // Light goes a little way into wax: the edge of the shade is warm and soft.
  vec3 lit = vec3(1., .95, .88) * 2. * sat(nl) * sh + vec3(.22, .08, .05) * sat(.35 - abs(nl)) * ao;
  lit += (vec3(.24, .29, .4) + vec3(.12, .13, .16) * n.y + .22 * sat(n.z)) * ao;
  vec3 c = base * lit;
  c += (.34 * gloss(n, v, l, .56) * sh + .07 * gloss(n, v, vec3(.572, .477, .667), .5) * ao) * vec3(1., .97, .92);
  c += (base * .7 + .05) * fr * (.3 + .7 * ao);
  c += base * glow * (.35 + .5 * uSend + .15 * uPing);
  return c;
}

vec4 blob(vec2 p) {
  float s = length(p / vec2(.95, .07));
  vec4 col = vec4(0., 0., 0., 1.) * .34 * exp(-s * s) * (1. - uHop * 2.);
  if (abs(p.x) > 1.12 || p.y > 1.82 + uHop) return col;
  setPose();
  vec3 ro, rd; camera(p, ro, rd);
  // near: the closest pass by a part that the ray then missed. It gives the clean edge, also inside.
  float t = 7.6, last = 1e3, near = uPx, tn = -1., hit = -1.;
  for (int i = 0; i < 64; i++) {
    float d = map(ro + rd * t);
    if (d < .0012) { hit = t; break; }
    if (d > last && last < near) { near = last; tn = t - last; }
    last = d; t += d;
    if (t > 9.5) break;
  }
  float edge = 1. - near / uPx;
  if (hit > 0.) {
    vec3 c = light(ro + rd * hit, rd, true);
    if (tn > 0. && hit - tn > .008) c = mix(c, light(ro + rd * tn, rd, false), edge);
    return vec4(tone(c), 1.);
  }
  return tn > 0. ? over(col, tone(light(ro + rd * tn, rd, true)), edge) : col;
}
`,
} satisfies OptimusBlob;
