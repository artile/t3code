import type { OptimusBlob } from "../blob";

export default {
  id: "mercury",
  name: "Ртуть",
  march: true,
  glsl: `
// Set once for each pixel by pose(), read by map().
mat2 gTurn, gNod;
vec3 gScale;
float gJoy, gLift, gRest, gCrest, gFin, gFinX, gFace;
vec4 gDrop[4];
// 0 while he looks for himself in the mirror: a drop there is only a smudge.
float gDrops;

float wave(float t) { return .5 + .5 * sin(t); }

void pose() {
  gDrops = 1.;
  gRest = smoothstep(0., 1., 1. - uAwake);
  float perk = max(uPing, uWait * .35), sy = 1. - uSquash;
  gScale = vec3(1. / sqrt(sy), sy, 1. / sqrt(sy)) * vec3(1. - .1 * uSend, 1. + .05 * uSend, 1. - .08 * uSend);
  gTurn = rot(uLookX * .4); gNod = rot(uLookY * .16);
  gCrest = mix(1. + .1 * uSend + .07 * uTyping * (.6 + .4 * sin(uFlow * 3.1)) + .06 * uKey + .08 * perk, .3, gRest);
  gFin = mix(1. + .07 * perk + .03 * uBreath - .5 * uSend, .2, gRest);
  gFinX = .05 * uSent + .03 * perk - .2 * uSend;
  gJoy = max(uSent, smoothstep(0., .5, uPoke));
  gLift = .035 * gJoy + .025 * perk;
  gFace = (1. - gRest) * (1. - .5 * uSend);
  // Drops leave him and come home. While a message goes out they are all inside.
  float home = uSend * (1. - uSent), joy = uSent;
  float a = smoothstep(.15, .85, wave(uTime * .55)), b = smoothstep(.2, .8, wave(uTime * .38 + 2.1));
  vec3 d0 = vec3(mix(.7, 1.06, a), .075, .28), d1 = vec3(-mix(.68, .98, b), .055, .34);
  vec3 d2 = vec3(.9, mix(1.45, 1.78, smoothstep(.3, 1., wave(uTime * .7 + 4.))), 0.);
  d0 = mix(d0, vec3(1.12, .72 + uHop, .1), joy); d1 = mix(d1, vec3(-1.14, .8 + uHop, .1), joy);
  d2 = mix(d2, vec3(.52, 1.82, .1), joy);
  gDrop[0] = vec4(mix(d0, vec3(.2, .3, 0.), home), .075);
  gDrop[1] = vec4(mix(d1, vec3(-.2, .3, 0.), home), .055);
  gDrop[2] = vec4(mix(d2, vec3(.3, .4, 0.), max(home, gRest)), .04);
  // The one that says a card waits hangs over his shoulder, on the side of the list.
  float w = max(uWait, uPing);
  gDrop[3] = vec4(mix(vec3(-.3, 1.1, 0.), vec3(-1.12, 1.42 + .04 * sin(uTime * 1.9) + .1 * uPing, .15), smoothstep(0., 1., w)), .15 * smoothstep(0., .3, w) - .065);
}

vec3 local(vec3 p) {
  p.y -= uHop; p /= gScale;
  float h = sat(p.y / 1.7);
  p.x -= uDragX * .16 * h * h; p.y -= uDragY * .05 * h;
  // A click sets him wobbling.
  p.x += .16 * uPoke * (1. - uPoke) * sin(p.y * 7. + uPoke * 14.);
  p.xz = gTurn * p.xz;
  p.y -= .5; p.yz = gNod * p.yz; p.y += .5;
  return p;
}

float eyeAt(vec3 p) {
  float x = p.x - uLookX * .035;
  vec2 e = vec2(abs(x) - .262, p.y - mix(.84, .5, gRest) - uLookY * .025 * uAwake);
  // Less slant than the stock eye: calm, not cross.
  e.y += e.x * mix(.13 * (1. - gJoy), .25, gRest) - .012 * gJoy;
  // Asleep the lids hang.
  e.y -= 3. * e.x * e.x * gRest;
  return sdEye(e, vec2(.15, .07 + .012 * uPing), uBlink * (1. - gJoy), gJoy);
}
/** The face plate alone: narrow at the chin, with a keel. */
float plate(vec3 p, float x) {
  vec3 q = vec3(x, p.y - .43, p.z - .36);
  float w = .3 + .1 * q.y;
  // The top edge climbs to the ridge between the eyes.
  q.y += (x - .1) * .55 * smoothstep(-.15, .25, q.y);
  return smin(sdBox(q, vec3(w, .28, .24), .13), sdCapsule(p, vec3(0., .2, .58), vec3(0., .78, .585), .03), .14);
}

float map(vec3 w) {
  float drops = 1e3;
  if (gDrops > 0.) for (int i = 0; i < 4; i++) drops = min(drops, length(w - gDrop[i].xyz) - gDrop[i].w);
  vec3 p = local(w);
  float x = sqrt(p.x * p.x + .0008);
  vec3 q = vec3(x, p.yz);
  float d = smin(sdEllipsoid(p - vec3(0., .95, 0.), vec3(.64, .6, .57)), sdBox(p - vec3(0., .5, -.02), vec3(.6, .42, .44), .24), .22);
  // The drop he is pulled out of.
  d = smin(d, sdEllipsoid(p - vec3(0., .2, 0.), vec3(.72, .22, .52)), .22);
  // Ears and fins.
  float ear = sdEllipsoid(q - vec3(.66, .84, .02), vec3(.13, .2, .2) * (1. - .45 * uSend));
  float lag = uDragX * .07 * sign(p.x);
  float fin = sdHorn(q, vec3(.735, .84, 0.), vec3(.835 + gFinX + lag, .84 + .76 * gFin, -.04), .15, .048);
  d = smin(d, smin(ear, fin, .1), .1);
  // The crest, pulled out of the forehead.
  float crest = sdHorn(p, vec3(0., 1.06, .46), vec3(0., 1.06 + .6 * gCrest, .16), .13, .035);
  d = smin(d, crest, .16);
  // The message pulls him into a tall tear; asleep he sinks back to a low drop.
  if (uSend > .01) {
    float tear = smin(sdEllipsoid(p - vec3(0., .62, 0.), vec3(.6, .62, .55)), sdHorn(p, vec3(0., .85, 0.), vec3(0., 1.78, 0.), .46, .02), .3);
    d = mix(d, tear, .76 * uSend);
  }
  if (gRest > .01) {
    float low = sdEllipsoid(p - vec3(0., .36, 0.), vec3(.86, .4, .6));
    low = smin(low, sdHorn(q, vec3(.6, .5, 0.), vec3(.78, .8, 0.), .13, .03), .2);
    low = smin(low, sdHorn(p, vec3(0., .6, .2), vec3(0., .86, .12), .12, .03), .22);
    d = mix(d, low, gRest);
  }
  // Ferrofluid spikes beside it while the reader types.
  if (uTyping > .01) {
    float s = sign(p.x), g = uTyping * (1. - uSend);
    float root = .055 * smoothstep(0., .5, g), y = 1.38 + .09 * smoothstep(0., .5, g) - .3 * uSend;
    float l1 = g * (.17 + .06 * sin(uFlow * 2.7 + s) + .07 * uKey), l2 = g * (.12 + .05 * sin(uFlow * 3.3 + 2. + s * 2.) + .05 * uKey);
    d = smin(d, sdHorn(q, vec3(.2, y, .1), vec3(.235, y + l1, .1), root, .006), .09);
    d = smin(d, sdHorn(q, vec3(.4, y - .11, .08), vec3(.455, y - .11 + l2, .08), root, .006), .09);
  }
  if (d < .2 && p.z > 0.) {
    float m = plate(p, x);
    m += .012 * exp(-pow((p.y - .42 + x * .3) / .022, 2.)) * smoothstep(.08, .14, x);
    d = mix(d, smin(d, m, .035), gFace);
    // The brow, low in the middle.
    d = smin(d, sdCapsule(q, vec3(.05, .94 + gLift, .56), vec3(.48 - .12 * uSend, 1.015 + gLift, .39 + .05 * uSend), .055 - .12 * gRest), .08);
    float e = eyeAt(p) - .012;
    d = smax(d, smin(-e, d + .07, .03), .04);
  }
  d *= min(gScale.x, gScale.y);
  return gDrops > 0. ? smin(d, drops, .09) : d;
}

float panel(vec2 p, vec2 c, vec2 r, float soft) { vec2 q = abs(p - c) - r; return smoothstep(soft, -soft, max(q.x, q.y)); }
/** The studio he mirrors: a blue wall on one side, a red one on the other, white boxes over him.
 * On a thin part the strip light would be under a pixel, so it gets wide and dim. */
vec3 studio(vec3 r, float thin) {
  float az = atan(r.x, r.z), y = r.y, s = abs(az), up = smoothstep(-.05, .02, y);
  // Plain chrome: a dark horizon, light over it, a pale floor under it.
  vec3 c = vec3(.9, .95, 1.06) * mix(.08 + .62 * smoothstep(-.05, -.75, y), .05 + 1.05 * smoothstep(-.02, .62, y), up);
  // The same horizon in each wall: deep at the line, full colour over it, a dim floor.
  float glow = mix(.12 + .55 * smoothstep(-.06, -.6, y), .3 + 1.1 * smoothstep(-.02, .5, y), up);
  vec3 wall = az < 0. ? mix(hex(0x0a22c8), hex(0x2272ff), glow * .8) : mix(hex(0xb8060e), hex(0xff3a22), glow * .8);
  wall *= glow * (1.25 - .75 * smoothstep(.7, 2.5, s));
  c = mix(c, wall, smoothstep(.34, .66, s) * smoothstep(-.98, -.7, y) * smoothstep(.86, .66, y));
  // Lights: a long strip on each side, a box in front, the ceiling.
  c = mix(c, vec3(1.6), .8 * (1. - .55 * thin) * smoothstep(.13 + .4 * thin, .03, abs(s + y * .25 - 1.42)) * smoothstep(-.5, -.1, y) * smoothstep(.85, .5, y));
  c = mix(c, vec3(1.7, 1.75, 1.85), smoothstep(.8, .93, y));
  c = mix(c, vec3(2.4), panel(vec2(az, y), vec2(-.44, .52), vec2(.22, .12), .03));
  // Behind him: a thin rim of light, plain in the middle.
  vec3 rim = mix(vec3(.42, .47, .56), az < 0. ? vec3(.1, .42, 1.4) : vec3(1.4, .2, .12), smoothstep(.0, .3, abs(r.x)));
  return mix(c, rim, smoothstep(2.4, 2.95, s) * smoothstep(.85, .6, y));
}

vec4 blob(vec2 p) {
  if (abs(p.x) > 1.35 || p.y > 2.04) return vec4(0.);
  pose();
  vec3 ro, rd; camera(p, ro, rd);
  float air = 1. - uHop * 2.;
  vec2 f = (p - vec2(0., -.005)) / vec2(.62 * gScale.x, .055);
  vec4 col = vec4(vec3(0.), .34 * exp(-dot(f, f)) * air);
  for (int i = 0; i < 2; i++) {
    vec4 b = gDrop[i]; vec2 g = (p - vec2(b.x, b.y - b.w)) / vec2(b.w * 1.5, .02);
    col = over(col, vec3(0.), .3 * exp(-dot(g, g)) * smoothstep(.2, .0, b.y - b.w));
  }
  float edge, t = march(ro, rd, 7.6, 9.6, 64, edge);
  if (t < 0.) return col;
  vec3 pos = ro + rd * t, v = -rd, n = normalAt(pos, max(.003, uPx * .6)), q = local(pos);
  // Rings run over the metal from the place of the key stroke.
  vec3 from = pos - vec3(uLookX * .5, .1, .5); float far = length(from);
  float ring = far - (1. - uKey) * 1.5;
  float bump = uKey * (1. - uKey) * 1.6 * sin(ring * 26.) * exp(-ring * ring * 22.) + .05 * uTyping * sin(far * 24. - uFlow * 5.) * exp(-far * 1.6) + .07 * uSend * sin(pos.y * 22. - uFlow * 5.);
  bump += .5 * uPoke * (1. - uPoke) * sin(length(pos.xy - vec2(0., .8)) * 20. + uPoke * 16.);
  n = normalize(n + bump * (from / far - n * dot(n, from / far)));
  vec3 r = reflect(rd, n);
  float ao = occlusion(pos, n), open = 1., s = .05;
  gDrops = 0.;
  for (int i = 0; i < 6; i++) { float d = map(pos + n * .01 + r * s); open = min(open, 7. * d / s); s += clamp(d, .04, .25); }
  open = smoothstep(0., 1., sat(open));
  vec3 c = studio(r, smoothstep(.66, .76, abs(q.x)) * smoothstep(.9, 1.1, q.y));
  // The face plate is brighter steel: it keeps the light and loses most of the colour.
  float x = sqrt(q.x * q.x + .0008), steel = smoothstep(.03, .0, plate(q, x)) * step(0., q.z) * gFace;
  float lum = dot(c, vec3(.35, .5, .15));
  c = mix(c, vec3(.93, .97, 1.05) * (.42 + lum * 1.15), steel * .85);
  c *= mix(.22, 1., open) * mix(.35, 1., ao);
  if (q.z > 0.) {
    float e = eyeAt(q), power = (1. - .75 * uBlink * (1. - gJoy)) * (1. - .6 * gRest);
    // The light in the slot is brightest where he looks.
    vec2 g = vec2(abs(q.x - uLookX * .1) - .262, q.y - .84 - uLookY * .05) / vec2(.11, .07);
    vec3 light = mix(hex(0x19b4f5), vec3(.95, 1.05, 1.1), max(exp(-dot(g, g)), uBlink * (1. - gJoy)));
    c = mix(c, light * (1.5 + uSend), sat(.5 - e / max(uPx, .006)) * mix(1., .75, gRest));
    c += hex(0x2bb4ff) * (.55 + .7 * uSend) * exp(-max(e, 0.) * 17.) * power;
  }
  float hint = smoothstep(.02, .0, length(pos - gDrop[3].xyz) - gDrop[3].w) * uWait;
  c += hex(0x4fd0ff) * hint * (.7 + .45 * sin(uTime * 2.4)) * (.3 + .7 * sat(n.z));
  return over(col, tone(c), edge);
}
`,
} satisfies OptimusBlob;
