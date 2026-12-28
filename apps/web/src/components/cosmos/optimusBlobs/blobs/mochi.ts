import type { OptimusBlob } from "../blob";

/** Two stacked rice cakes, a blue one on a red one, that live like a cat. */
export default {
  id: "mochi",
  name: "Моті",
  march: true,
  glsl: `
// Set once per picture point by life(): how the dough stands now.
float gUp, gWide, gDent, gSleep, gWag, gLen;
vec3 gEar[2]; // lean out, turn, bend of the tip
mat2 gLean[2], gTurn[2], gNod, gFace, gTail;
vec2 gPaw; // how deep each paw kneads
// Distances to the parts, left behind by map().
float dHead, dBelly, dPlate, dEar, dCup, dPaw, dTail, dCrest, dBay;
vec3 gQ, gC;
vec2 gT;

/** A cone with round ends on the y axis. Its sides run into the ends without a seam. */
float cone(vec3 p, float h, float ra, float rb) {
  float b = (ra - rb) / h, a = sqrt(1. - b * b);
  vec2 q = vec2(length(p.xz), p.y);
  float k = dot(q, vec2(-b, a));
  return k < 0. ? length(q) - ra : k > a * h ? length(q - vec2(0., h)) - rb : dot(q, vec2(a, b)) - ra;
}
/** A soft line pressed into the dough. */
float line(float d, float w) { return smoothstep(w + .008, w - .006, d); }
/** A short flick now and then, on its own clock for each ear. */
float flick(float seed) {
  float t = uTime * .31 + seed, i = floor(t), f = sat(fract(t) * 7.);
  return step(.5, hash11(i + seed * 7.)) * sin(f * PI) * sin(f * TAU);
}
void life() {
  gSleep = smoothstep(0., 1., 1. - uAwake);
  gUp = (1. - uSquash * 1.1) * (1. + .2 * uSend) * (1. - .2 * gSleep) * (1. + .028 * uBreath);
  gWide = 1. / sqrt(gUp);
  gDent = 1. - pow(1. - uPoke, 3.);
  gWag = uSent * sin(uTime * 14.);
  gLen = mix(.74, .5, gSleep) / mix(1., gUp, .8);
  gNod = rot(uLookY * .15); gFace = rot(uLookX * .42);
  float snap = smoothstep(1., .72, uPing) * smoothstep(0., .45, uPing);
  float low = sat(-uLookY) * uTyping, l = sat(-uLookX), r = sat(uLookX);
  float both = .17 + .1 * low - .08 * uSend + .14 * uSent;
  // The near ear goes to the event first and most; a card always comes from the left.
  gEar[0] = vec3(both + .16 * l + .34 * snap + .12 * uWait + .16 * flick(.3), -.3 * uLookX + .15 - .5 * snap - .25 * uWait + .5 * low * r, .16 * uDragX + .1 * gWag);
  gEar[1] = vec3(both + .16 * r - .05 * uWait + .16 * flick(.8), .3 * uLookX + .15 + .5 * low * l, -.16 * uDragX - .1 * gWag);
  for (int i = 0; i < 2; i++) {
    gEar[i] = mix(gEar[i], vec3(2.05, .1, 0.), gSleep);
    gLean[i] = rot(gEar[i].x); gTurn[i] = rot(gEar[i].y);
  }
  gTail = rot(.62 + .16 * sin(uTime * 1.3) + .2 * gWag + .15 * uDragX + .95 * gSleep);
  float s = sin(uFlow * 1.7);
  gPaw = (.4 * uTyping + .6 * uKey) * vec2(.5 + .5 * s, .5 - .5 * s);
}
/** Dough: the foot stays on the field, the top leans and trails. */
vec3 pose(vec3 p) {
  p.y -= uHop;
  float h = sat(p.y / 1.3);
  p.x -= (.17 * uDragX + .05 * uLookX + .05 * gWag) * h * h;
  p.y = (p.y + .05 * uDragY * h) / gUp;
  p.xz /= mix(1., gWide, 1.25 - .5 * h) * (1. + .045 * uBreath * (1. - h));
  return p;
}
float map(vec3 p) {
  vec3 b = pose(p), q = b;
  float h = smoothstep(-.2, .35, b.y);
  q.xz = mix(q.xz, gFace * q.xz, h);
  q.yz = mix(q.yz, gNod * q.yz, h);
  gQ = q;
  vec3 a = vec3(abs(q.x), q.yz);

  // The red cake, pressed flat by the blue one. Its front lip hangs over the edge.
  dBelly = sdEllipsoid(q - vec3(0., .3, 0.), vec3(.87, .38, .71));
  dBelly = smax(dBelly, -b.y - .07 * smoothstep(.1, .6, b.z), .18);
  dHead = smin(sdEllipsoid(q - vec3(0., .68, 0.), vec3(.8, .56, .64)), sdEllipsoid(a - vec3(.39, .47, .1), vec3(.36, .29, .5)), .2);
  // The crest: a fold pinched up from the forehead, and the brow it pulls along.
  dCrest = dBay = 1.;
  // Far from a part, a bound that is never too long stands in for it.
  if (dHead > .45) dHead -= .15;
  else {
    // The helmet opens for the eyes: a shallow bay under a soft brow.
    dBay = sdBox(a.xy - vec2(0., .69 + a.x * .03), vec2(.53, .155), .15);
    dHead = smin(dHead, sdHorn(a, vec3(0., .87, .56), vec3(.5, .91, .34), .035, .04), .12);
    if (q.z > 0.) dHead += .045 * smoothstep(.03, -.05, dBay);
    // The crest: a fold pinched up from the forehead.
    float ridge = smax(dHead - .06, a.x - .035 - .3 * sat(q.y - .82), .05);
    dCrest = smin(max(smax(ridge, .8 - q.y, .06), -q.z - .1), sdEllipsoid(q - vec3(0., 1.2, .1), vec3(.17, .12, .2)), .1);
    dHead = smin(dHead, dCrest, .012);
    // The finger that clicked him.
    if (gDent > .002) { vec3 f = q - vec3(.4, 1.02, .42); dHead += gDent * .22 * exp(-dot(f, f) * 16.); }
  }

  // The face plate: a full muzzle, a shield with its point up.
  dPlate = length(q - vec3(0., .42, .52)) - .4;
  if (dPlate < .26) {
    dPlate = sdBox(vec3(a.x * (1. + .9 * sat(.46 - a.y)), a.y - .405, q.z - .56 + .25 * a.x * a.x), vec3(.285, .175, .19), .15);
    dPlate = smin(dPlate, sdEllipsoid(q - vec3(0., .53, .6), vec3(.1, .1, .1)), .14) * .9;
  }

  // An ear: a tall soft fin with a red cup.
  int i = q.x < 0. ? 0 : 1;
  vec3 k = a - vec3(.51, .79, -.04);
  dEar = length(k) - gLen - .1;
  dCup = 1.;
  if (dEar < .26) {
    k.xy = gLean[i] * k.xy; k.xz = gTurn[i] * k.xz;
    k.x -= (gEar[i].z * sign(q.x) - .1) * k.y * k.y;
    k.z *= 1.4;
    float outer = cone(k, gLen, .25, .07) * .8;
    dCup = cone(k - vec3(0., .12, .24 - .13 * k.y), gLen - .13, .165, .035) * .8;
    dEar = smax(outer, -dCup, .05);
    dCup += outer;
  }

  // Paws on the edge of the field.
  float w = b.x < 0. ? gPaw.x : gPaw.y;
  gC = vec3(abs(b.x) - .36, b.y - .1 + .04 * w, b.z - .66 + .16 * gSleep);
  dPaw = sdEllipsoid(gC, vec3(.15 + .03 * w, .115 - .03 * w, .17));

  // The tail tip looks out behind him.
  gT = gTail * (b.xy - vec2(.84, .46 - .1 * gSleep));
  vec2 ta = vec2(gT.x, abs(gT.y));
  dTail = length(vec2(ta.y * .5 < ta.x * .87 ? abs(length(ta) - .3) : length(ta - vec2(.15, .26)), b.z + .25)) - .09;

  float d = smin(smin(dHead, dBelly, .04), dEar, .09);
  d = min(smin(smin(d, dPlate, .05), dPaw, .045), dTail);
  return d * min(gUp, 1.) * (.92 - .3 * gDent);
}
float shade(vec3 p, vec3 l) {
  float r = 1., t = .04;
  for (int i = 0; i < 5; i++) { float d = map(p + l * t); r = min(r, 4.5 * d / t); t += clamp(d, .09, .3); if (r < .02 || t > 1.2) break; }
  return smoothstep(0., 1., sat(r));
}

vec4 cat(vec2 p) {
  if (abs(p.x) > 1.45 || p.y > 2.04) return vec4(0.);
  life();
  float floorShade = .4 * pow(sat(1. - length((p - vec2(0., -.06)) / vec2(1.25 * gWide, .13))), 1.6) * (1. - 1.8 * uHop);
  vec4 col = vec4(0., 0., 0., floorShade);
  // The air between the ears and beside him.
  if (abs(p.x) < .2 && p.y - uHop > 1.45 * gUp) return col;
  if (uAwake > .98 && abs(p.x) > 1.28 && (p.x < 0. || p.y > 1.1 + uHop)) return col;
  vec3 ro, rd; camera(p, ro, rd);
  float t = 7.55, near = 1., tn = t, edge = 1.;
  bool hit = false;
  for (int i = 0; i < 64 && t < 9.15; i++) {
    float d = map(ro + rd * t);
    if (d < uPx * .3) { hit = true; t += d; t += map(ro + rd * t); break; }
    if (d < near) { near = d; tn = t; }
    // Along the rim the steps would starve; there they keep a least length.
    t += d > uPx * 2. ? d : max(d, .004 + .0008 * float(max(i - 16, 0)));
  }
  if (!hit) { edge = sat(1. - near / uPx); t = tn; if (edge <= 0.) return col; }
  vec3 pos = ro + rd * t;
  vec3 n = normalAt(pos, .003), v = -rd, l = normalize(vec3(-.55, .8, .62));
  map(pos);
  vec3 q = gQ, toe = gC;
  float aa = uPx * 1.2;
  float head = dHead, belly = dBelly, plate = dPlate, crest = dCrest, ear = dEar, cup = dCup, paw = dPaw, tail = dTail;

  float dBayAt = dBay, tailAt = atan(gT.y, gT.x);
  vec3 BLUE = hex(0x1450f5), RED = hex(0xee2a22), CREAM = hex(0xffeed2);
  float two = smoothstep(-aa, aa, belly - min(head, ear));
  vec3 base = mix(RED, BLUE, two) * (1. - 2. * two * (1. - two));
  float own = step(head, min(ear, belly));
  base = mix(base, hex(0x2a74ff), smoothstep(.006, -.006, crest - head - .004) * own);
  if (q.z > 0.) base = mix(base, hex(0x0a2fb8), smoothstep(.02, -.03, dBayAt) * smoothstep(-.006, .006, crest - head - .004) * own);
  float w = smoothstep(.008, -.008, cup) * smoothstep(-.02, .02, min(head, belly) - ear);
  base = mix(base, RED, w) * (1. - 2.4 * w * (1. - w));
  if (tail < min(min(head, ear), min(belly, paw))) base = mix(BLUE, RED, smoothstep(-.02, .02, tailAt - .42));
  float isPaw = smoothstep(aa, -aa, paw - min(belly, plate));
  base = mix(base, RED * (1. - .55 * line(sdSegment(vec2(abs(toe.x), toe.y), vec2(.05, -.09), vec2(.045, -.015)), .008) * step(0., toe.z)), isPaw);
  float isPlate = smoothstep(aa, -aa, plate - min(min(head, belly), paw));
  // Vents of a face plate, whiskers of a cat; and a cat's mouth.
  vec2 m = vec2(abs(q.x), q.y);
  float vent = min(sdSegment(m, vec2(.14, .455), vec2(.23, .47)), sdSegment(m, vec2(.14, .385), vec2(.22, .385)));
  float mouth = max(abs(length(m - vec2(.046, .352)) - .046), m.y - .356);
  base = mix(base, CREAM * mix(vec3(1.), vec3(.42, .25, .22), max(line(vent, .011), line(mouth, .008))), isPlate);

  float ao = sat(1. - 5. * (.05 - map(pos + n * .05)) - 2.2 * (.16 - map(pos + n * .16))), nl = dot(n, l), nv = sat(dot(n, v)), sh = nl > 0. ? shade(pos + n * .02, l) * smoothstep(0., .25, nl) : 0.;
  // Dough: light wraps round, and where it turns to shade it keeps its own colour.
  vec3 wrap = .2 + .5 * base;
  vec3 dif = pow(sat((nl + wrap) / (1. + wrap)), vec3(1.5)) * mix(vec3(sh), vec3(1.), .15 + .35 * base);
  vec3 c = base * (dif * vec3(2.2, 2.1, 1.95) * (.45 + .55 * ao) + ao * mix(vec3(.12, .13, .2), vec3(.4, .46, .6), .5 + .5 * n.y));
  // Light that went in and comes out again: thin parts glow.
  float thin = sat(1. + map(pos - normalize(n - l * .4) * .17) / .17);
  c += pow(base, vec3(.7)) * thin * .5;
  // A lump of light for each breath of the message, swallowed from the field upwards.
  float up = fract(uFlow * .2) * 1.7 - .2;
  c += (base * 1.2 + vec3(0., .05, .1)) * uSend * (.12 + .9 * exp(-pow((q.y - up) * 5., 2.))) * nv;
  // Flour: a pale bloom at the outline, soft patches on top, fine grain all over.
  float grain = hash31(floor(q * 260.)) * .5 + noise(q * 120.) * .5;
  float dust = smoothstep(.4, .8, noise(q * 4. + 3.1) * .75 + grain * .3) * sat(n.y * .9 + .1);
  vec3 flour = vec3(.88, .95, 1.) * (.3 + .8 * sat(nl) * sh);
  c = mix(c, flour, .2 * dust + .3 * pow(1. - nv, 2.6) * (.3 + .7 * ao));
  c += vec3(.9, .95, 1.) * gloss(n, v, l, .62) * sh * .12;
  c *= .95 + .1 * grain;
  // A card waits: the fold on his forehead warms up and cools down.
  c += vec3(.16, .42, .6) * uWait * (.5 - .5 * cos(uTime * 2.2)) * smoothstep(.01, -.01, crest - head - .004) * own;

  if (q.z > 0. && isPlate < .5) {
    float side = sign(q.x);
    vec2 g = vec2(abs(q.x) - .32, q.y - .7);
    float shut = uBlink * (1. - uSent), happy = smoothstep(.25, .75, uSent);
    // The upper lid is nearly flat: calm, a little stern. It comes down slowly.
    float eye = (length(g / vec2(.15, .15)) - 1.) * .15;
    eye = smax(eye, g.y - mix(.13 + g.x * .02, -.17, shut), .09);
    float arc = smax(abs(length(g + vec2(0., .09)) - .13) - .033, -g.y - .03, .03);
    eye = mix(eye, arc, happy);
    c = mix(c, hex(0x08175c) * (.6 + .4 * ao), .8 * smoothstep(.035, .0, eye));
    vec3 lit = mix(hex(0x7fdcff), vec3(1.), smoothstep(-.14, .05, g.y));
    c += hex(0x4fc4ff) * .8 * uSend * (1. - shut) * exp(-max(eye, 0.) * 16.);
    vec2 u = vec2(q.x - side * .312 - uLookX * .045, q.y - .695 - uLookY * .035);
    float open = 1. - smoothstep(0., .4, happy);
    float pupil = length(u / vec2(.066 + .02 * uPing + .008 * uTyping, .094)) - 1.;
    lit = mix(lit, hex(0x07124a), smoothstep(.1, -.1, pupil) * open);
    lit = mix(lit, vec3(1.3), max(smoothstep(.028, .018, length(u - vec2(-.025, .04))), .6 * smoothstep(.016, .008, length(u - vec2(.024, -.04)))) * open);
    c = mix(c, lit, smoothstep(aa, -aa, eye));
    float crease = smax(abs(length(g - vec2(0., .13)) - .2) - .017, abs(g.x) - .13, .02);
    c = mix(c, hex(0x040a34), smoothstep(aa, -aa, crease) * smoothstep(.7, 1., shut) * step(g.y, .05));
  }
  col = over(col, tone(c), edge);
  return col;
}
vec4 blob(vec2 p) {
  vec4 col = cat(p);
  // A click knocks a puff of flour off him.
  if (uPoke > .02) for (float i = 0.; i < 8.; i++) {
    vec2 k = hash22(vec2(i, 4.));
    float a = i * .8 + k.x, size = .014 + .022 * k.y;
    float d = length(p - vec2(.44, 1.12) - (.14 + (1. - uPoke) * (.2 + .22 * k.x)) * vec2(cos(a), sin(a) + .2)) - size;
    col = over(col, vec3(1., .97, .92), smoothstep(size * .7, -size * .7, d) * smoothstep(1., .85, uPoke) * smoothstep(0., .4, uPoke) * .9);
  }
  return col;
}
`,
} satisfies OptimusBlob;
