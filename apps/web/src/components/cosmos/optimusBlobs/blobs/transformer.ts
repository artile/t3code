import type { OptimusBlob } from "../blob";

/** A vinyl toy head that folds into a small delivery truck: ears = wheels, cap = cargo box, eyes = headlights. */
export default {
  id: "transformer",
  name: "Вантажик",
  march: true,
  glsl: `
// 0 body, 1 cap and cargo box, 2 glass, 3 muzzle and bumper, 4 wheels, 5 roof plate, 6 beacon.
int part;
// Distance to the nearest neighbour panel: the light lives in that gap.
float gap;
// How far each group is on its way from head to truck, and the burst in the middle.
float mW, mB, mF, burst, lift, yaw;
vec3 bodyC, bodyH, capC, capH, glassC, glassH, lipC, lipH, wheelA, wheelB, roofC;
float bodyR, capR, wheelR, capTilt;

void pose() {
  mW = smoothstep(0., .62, uSend);
  mB = smoothstep(.12, .82, uSend);
  mF = smoothstep(.25, .93, uSend);
  burst = 4. * mB * (1. - mB) * (1. - 2. * uHop);
  lift = uAwake * sat(max(uPing, .85 * uWait));
  yaw = .62 * mB;
  float open = .012 * uAwake, k = uKey * (1. - mB);
  bodyC = mix(vec3(0., .73, 0.), vec3(0., .76, .17), mB);
  bodyH = mix(vec3(.71, .71, .52), vec3(.53, .53, .41), mB);
  bodyR = mix(.4, .2, mB);
  capC = mix(vec3(0., 1.215 + open + .035 * k + .01 * uBreath, .02), vec3(0., .9, -.6), mB) + vec3(0., .16, -.1) * burst;
  capH = mix(vec3(.735, .25, .57), vec3(.56, .58, .52), mB);
  capR = mix(.21, .13, mB);
  capTilt = -.55 * burst;
  glassC = mix(vec3(0., .77, .47), vec3(0., .99, .52), mF) + vec3(0., 0., .06) * burst;
  glassH = mix(vec3(.53, .215, .12), vec3(.44, .2, .1), mF);
  lipC = mix(vec3(0., .31 - .025 * k - .012 * uSent, .46 + .02 * k), vec3(0., .31, .56), mF) + vec3(0., -.02, .12) * burst;
  lipH = mix(vec3(.33, .13, .12), vec3(.5, .08, .09), mF);
  wheelR = mix(.27, .24, mW);
  float out_ = .14 * 4. * mW * (1. - mW);
  vec3 ear = vec3(.79 - .04 * k + open, .76 + .03 * uPoke, -.02);
  wheelA = mix(ear, vec3(.5, .24, .16), mW) + vec3(out_, 0., 0.);
  wheelB = mix(ear, vec3(.5, .24, -.78), mW) + vec3(out_, 0., 0.);
  roofC = mix(vec3(0., 1.47 + open + .035 * k, .02), vec3(0., 1.3, .16), mB) + vec3(0., .2, 0.) * burst;
}

// World to toy: hop, look, then the turn to the truck angle.
vec3 toy(vec3 p) {
  p.y -= .1 * burst + .006 * mF * sin(uFlow * 9.);
  p = alive(p);
  p.xz = rot(yaw) * p.xz;
  p.z -= .1 * mB;
  return p;
}

float sdWheel(vec3 q, vec3 c) {
  q -= c;
  return extrude(length(q.yz) - wheelR, q.x, mix(.12, .1, mW), .06);
}

float toyMap(vec3 p) {
  vec3 q = vec3(abs(p.x), p.yz);
  vec3 c = p - capC; c.yz = rot(capTilt) * c.yz;
  float cap = sdBox(c, capH, capR);
  float glass = sdBox(p - glassC, glassH, .1);
  float lip = sdBox(p - lipC, lipH, .08);
  float body = sdBox(p - bodyC, bodyH, bodyR);
  gap = min(cap, min(glass, lip));
  body = smax(body, .026 - gap, .03);
  float wheel = min(sdWheel(q, wheelA), sdWheel(q, wheelB));
  vec3 r = p - roofC;
  float plate = extrude(length(r.xz) - .15, r.y - .17 * lift, .035, .03);
  float lamp = extrude(length(r.xz) - .1, r.y - .07 * lift, .1 * lift + .01, .01);
  float d = body; part = 0;
  if (cap < d) { d = cap; part = 1; }
  if (glass < d) { d = glass; part = 2; }
  if (lip < d) { d = lip; part = 3; }
  if (wheel < d) { d = wheel; part = 4; }
  if (plate < d) { d = plate; part = 5; }
  if (lamp < d) { d = lamp; part = 6; }
  return d;
}
float map(vec3 p) { return toyMap(toy(p)); }

// Upright pills of light; on the truck they are round headlights.
float sdLight(vec2 q, float shut, float smile) {
  vec2 r = mix(vec2(.085, .13), vec2(.1), mF);
  r.y = mix(r.y, .016, shut);
  float pill = sdBox(q, r, min(r.x, r.y));
  float a = abs(length(q + vec2(0., .07)) - .125) - .032;
  float arc = smax(a, -q.y - .015, .03);
  return mix(pill, arc, smoothstep(0., 1., smile));
}

vec4 blob(vec2 p) {
  if (abs(p.x) > 1.35 || p.y > 2.04) return vec4(0.);
  pose();
  vec3 ro, rd; camera(p, ro, rd);
  // The shade lies on the real floor, under the real footprint.
  vec4 col = vec4(0.);
  float tf = -ro.y / rd.y;
  if (rd.y < 0. && tf < 11.) {
    vec3 f = ro + rd * tf; f.xz = rot(yaw + uLookX * .42) * f.xz; f.z -= .1 * mB;
    vec2 h = mix(vec2(.56, .4), vec2(.5, .82), mB);
    float d = sdBox(f.xz - vec2(0., -.22 * mB), h, .2), air = uHop + .1 * burst;
    float a = .42 * exp(-pow(max(d + .12, 0.) * (5.5 - 7. * air), 2.)) * (1. - 1.7 * air);
    col = vec4(vec3(.05, .02, .08) * a, a);
  }
  float edge, t = march(ro, rd, 7.1, 10.2, 64, edge);
  if (t < 0.) return col;

  vec3 pos = ro + rd * t, q = toy(pos);
  toyMap(q); int m = part; float g = gap;
  vec3 n = normalAt(pos, .002), v = -rd;
  vec3 ln = normalize(toy(pos + n * .01) - q);
  vec3 l = normalize(vec3(-.55, .85, .75)), l2 = normalize(vec3(.9, .25, .35));

  vec3 mint = hex(0x14b08a), cream = hex(0xf7e8cb), coral = hex(0xff6547), plum = hex(0x2b1638);
  vec3 base = m == 1 || m == 3 ? cream : m == 2 ? mix(plum, hex(0x2f6f7c), .75 * mF) : m == 5 ? coral : m == 6 ? hex(0xffa21f) : mint;
  float rough = m == 2 ? .16 : .43;

  if (m == 4) {
    // A tyre with a coral hub and five round holes that turn while he works.
    vec3 w = vec3(abs(q.x), q.yz);
    vec3 c = length(w - wheelA) < length(w - wheelB) ? wheelA : wheelB;
    vec2 u = (w - c).yz; float r = length(u);
    u = rot(uFlow * .7) * u;
    float a = mod(atan(u.y, u.x) + PI / 5., TAU / 5.) - PI / 5.;
    float hole = length(vec2(cos(a), sin(a)) * r - vec2(.105, 0.)) - .026;
    base = mix(plum * 1.3, coral, cover(r - wheelR * .66));
    base = mix(base, cream, cover(r - .045));
    base = mix(base, plum, cover(hole));
    // The rim shows from the front too.
    base = mix(base, coral, cover(abs(w.x - c.x - .07) - .014) * step(wheelR * .8, r));
  }
  if (m == 3) {
    // Three slots: a small mouth guard, then a grille.
    float x = q.x - clamp(round(q.x / .13), -1., 1.) * .13;
    float s = sdBox(vec2(x, q.y - lipC.y), vec2(.02, mix(.055, .035, mF)), .02);
    base = mix(base, plum, cover(s) * step(.4, ln.z));
  }
  if (m == 1) {
    // A mint stripe over the cap runs on over the cargo box.
    base = mix(base, coral, cover(abs(q.x) - .1) * smoothstep(.1, .3, ln.y + ln.z));
  }
  // Side windows open in the cab.
  if (m == 0) {
    float s = sdBox(q.zy - vec2(.2, .99), vec2(.17, .17) * mF, .06 * mF);
    base = mix(base, hex(0x2f6f7c) * .7, cover(s) * step(.6, abs(ln.x)) * mF);
  }

  float slit = m == 0 ? smoothstep(.05, .028, g) : 0.;
  base = mix(base, plum, slit * .85);
  float ao = occlusion(pos, n), sh = softShadow(pos + n * .012, l, 7.);
  float nl = dot(n, l), fres = pow(1. - sat(dot(n, v)), 3.);
  float wrap = sat(nl * .75 + .25);
  vec3 c = base * (wrap * mix(.3, 1., sh) * vec3(1.62, 1.52, 1.4) + ao * mix(vec3(.3, .24, .36), vec3(.52, .56, .66), .5 + .5 * n.y));
  // Light bounces inside soft vinyl: the shade side stays warm in its own colour.
  c += base * base * .25 * ao * sat(1. - wrap);
  c += gloss(n, v, l, rough) * sh * .8 + base * sat(dot(n, l2)) * .22 * ao;
  c += (base * .6 + .1) * fres * (.4 + .6 * ao);
  if (m == 2) {
    vec3 r = reflect(-v, n);
    c += vec3(.5, .6, .66) * smoothstep(.12, .5, r.y + r.x * -.25) * mix(.12, .3, mF);
    float s = q.x + (q.y - glassC.y) * .7;
    c += vec3(.55, .7, .72) * mF * .5 * (cover(abs(s + .12) - .06) + cover(abs(s - .02) - .02));
  }

  float on = uAwake * (.55 + .3 * uTyping + .8 * uKey + 1.1 * uSend + .4 * uSent);
  c += hex(0xffb95c) * on * slit * 1.15;

  // The eyes slide off the visor and become the headlights.
  float front = smoothstep(.25, .5, ln.z) * step(0., q.z);
  if (m == 0 || m == 2) {
    vec2 e = mix(vec2(.21, .77), vec2(.31, .54), mF);
    vec2 look = vec2(uLookX * .05, uLookY * .045) * (1. - mF);
    float side = q.x - look.x;
    vec2 u = vec2(abs(side) - e.x, q.y - e.y - look.y);
    float shut = uBlink * (1. - mF);
    float eye = sdLight(u, shut, max(uSent, smoothstep(.1, .6, uPoke)) * (1. - mF));
    c = mix(c, cream * .9, cover(abs(eye - .03) - .02) * front * mF);
    float flash = 1. + mF * (.5 + 1.2 * uSent * (.5 + .5 * sin(uTime * 20.)));
    float lit = mix(.22, 1., uAwake);
    c = mix(c, hex(0xfff3d6) * (1.7 + .9 * smoothstep(0., -.07, eye)) * flash * lit, cover(eye) * front);
    c += hex(0xffb765) * .42 * flash * lit * (1. - .6 * shut) * exp(-max(eye, 0.) * 15.) * front;
    // Cheeks: soft coral lamps, the turn signals of the truck.
    vec2 ck = mix(vec2(.5, .43), vec2(.45, .5), mF);
    float cheek = length((vec2(abs(q.x), q.y) - ck) / vec2(1.25, 1.)) - .055;
    if (m == 0) c = mix(c, coral * (1. + .7 * uSent), smoothstep(.035, -.03, cheek) * front * .85 * (1. - mF));
  }

  // The beacon: a beam that goes round, and its light on the cap.
  float turn = .5 + .5 * dot(normalize(q.xz - roofC.xz + 1e-4), vec2(cos(uTime * 4.), sin(uTime * 4.)));
  if (m == 6) c = mix(c, hex(0xff8410) * (.9 + 1.1 * turn * turn), lift);
  else {
    vec3 b = q - roofC - vec3(0., .06, 0.);
    c += base * hex(0xffa01c) * lift * (.5 + 2. * turn * turn) * .07 / (dot(b, b) + .03);
  }
  return over(col, tone(c), edge);
}
`,
} satisfies OptimusBlob;
