import type { OptimusBlob } from "../blob";

export default {
  id: "plush",
  name: "Плюш",
  march: true,
  glsl: `
const int BLUE = 0, FIN = 1, CREST = 2, PAD = 3, DARK = 4, PLATE = 5, BODY = 6, PAW = 7;
const vec3 NECK = vec3(0., .3, 0.);
// Set by map(): the cloth of the nearest surface and the length of its pile.
int part; float pile;
// Set once for a pixel: the turn of the head, fins (lean, curl) of each side, paws, fur length.
mat3 headR, headI; vec3 headAt; vec4 fins; vec3 pawL, pawR; float puff;

float bump(float x) { return exp(-x * x); }
vec3 finSpace(vec3 p) {
  bool r = p.x > 0.;
  vec2 f = r ? fins.xy : fins.zw;
  vec3 q = vec3(abs(p.x) - .7, p.y - .84, p.z + .04);
  q.xy = rot(f.x) * q.xy;
  if (q.y < 0.) return q;
  // Bent along an arc, so that the slab keeps its width.
  float side = f.y < 0. ? -1. : 1., R = .75 / max(abs(f.y), .02);
  vec2 v = vec2(R - q.x * side, q.y);
  return vec3((R - length(v)) * side, atan(v.y, v.x) * R, q.z);
}
vec3 bodySpace(vec3 p) { return headI * (p - NECK) + NECK + headAt; }

float map(vec3 p) {
  vec3 q = vec3(abs(p.x), p.yz);
  float L = .036 * puff;
  float d = smin(sdEllipsoid(p - vec3(0., .9, -.02), vec3(.62, .44, .5)), sdBox(p - vec3(0., .62, -.02), vec3(.6, .36, .44), .24), .2);
  // The face opening; the brow dips in the middle.
  float open = sdBox(vec2(q.x, p.y - .575 - q.x * .1), vec2(.43, .31), .15);
  d = smax(d, -max(open, .16 - p.z), .07) - L;
  part = BLUE; pile = L;

  float dark = sdEllipsoid(p - vec3(0., .66, 0.), vec3(.54, .4, .41)) - .01;
  if (dark < d) { d = dark; part = DARK; pile = .01; }
  float plate = sdBox(vec3(q.x, p.y - .39 + (min(q.x, .2) * .34 - .034) * smoothstep(.3, .56, p.y), p.z - .2 + q.x * .12), vec3(.35 + (p.y - .4) * .45, .19, .29), .1) - .014;
  if (plate < d) { d = plate; part = PLATE; pile = .014; }
  // The crest lies along the dome: a wedge, wide and pointed at the brow.
  float crest = sdBox(vec2(q.x, length(vec2(p.y - .9, (p.z + .02) * .9)) - .45), vec2(.125 - (p.y - .95) * .09, .1), .07);
  crest = smax(smax(crest, .93 + q.x * .7 - p.y, .06), -.12 - p.z, .08) - .024 * puff;
  if (crest < d) { d = crest; part = CREST; pile = .024 * puff; }
  float pad = sdEllipsoid(q - vec3(.67, .74, .0), vec3(.13, .19, .2)) - .032 * puff;
  if (pad < d) { d = pad; part = PAD; pile = .032 * puff; }
  if (q.x > .36 && p.y > .6) {
    vec3 f = finSpace(p);
    float fin = sdBox(f - vec3(0., .34 - f.x * .5, 0.), vec3(.115 - f.y * .05, .4, .1), .055) - L * .8;
    if (fin < d) { d = fin * .85; part = FIN; pile = L * .8; }
  }
  if (p.y < 1.) {
    vec3 b = bodySpace(p);
    float body = sdBox(b - vec3(0., .13, -.12), vec3(.74, .2, .3), .19) - L;
    if (body < d) { d = body; part = BODY; pile = L; }
    vec3 a = b.x > 0. ? pawR : pawL;
    float paw = sdHorn(b, vec3(sign(b.x) * .56, .16, .1), a, .1, .125) - .036 * puff;
    if (paw < d) { d = paw; part = PAW; pile = .036 * puff; }
  }
  return d;
}

float beads(vec2 p, float shut, float smile, float sleep) {
  vec2 q = vec2(abs(p.x) - .195, p.y - .725);
  q.y -= q.x * .07 * (1. - max(smile, shut));
  vec2 r = vec2(.102, mix(.112, .013, shut));
  float slab = sdBox(q, r, min(r.x, r.y) * .92);
  // Shut in joy: an arch. Shut in sleep: a hanging thread.
  // The heavy lid gives him his calm; it lifts when he pays attention.
  slab = smax(slab, q.y - .082 - q.x * .1 - .05 * max(max(uTyping * .4, uSend), uPing) - shut * .1, .03);
  float bow = q.y + (smile - sleep * .6) * (q.x * q.x * 6. - .035);
  float arc = length(vec2(max(abs(q.x) - .1, 0.), bow)) - .017;
  return mix(slab, arc, max(smile, sleep));
}

vec3 cloth(vec3 q, vec3 s, vec3 n, out float seam) {
  float ax = abs(q.x);
  seam = 0.;
  if (part == BLUE) { seam = bump((ax - .34 - (q.y - 1.) * .1) / .013) * smoothstep(.93, 1.04, q.y); return hex(0x1a55f2); }
  if (part == FIN) { seam = bump((s.x - 3.) / .012) * smoothstep(3.6, 3.5, s.y); return hex(0x1a55f2); }
  if (part == CREST) return hex(0xf03a26);
  if (part == PAD) return hex(0xf03a26);
  if (part == DARK) return hex(0x0b1330);
  if (part == PLATE) {
    seam = bump((ax - .13 - (q.y - .4) * .25) / .008) * smoothstep(.5, .47, q.y) * smoothstep(.2, .35, abs(fract(q.y * 26.) - .5) * 1.4);
    float warm = exp(-dot(vec2(ax - .25, q.y - .5), vec2(ax - .25, q.y - .5)) * 110.);
    return mix(hex(0xc3cede), hex(0xff8a80), warm * (.28 + .45 * max(uSent, uPoke)));
  }
  if (part == BODY) { seam = bump(s.x / .012); return hex(0xf03a26); }
  vec3 a = s.x > 0. ? pawR : pawL, w = s - a;
  seam = bump((abs(w.x) - .045) / .011) * smoothstep(.0, .05, dot(w, normalize(a - vec3(sign(s.x) * .56, .16, .1))));
  return hex(0x1a55f2);
}

vec4 blob(vec2 p) {
  if (abs(p.x) > 1.46) return vec4(0.);
  // The shade on the field.
  float up = 1. - uHop * 2.;
  vec4 col = vec4(0., 0., 0., .42 * up * bump(length((p - vec2(0., -.03)) / vec2(.86, .05 + uHop * .1))));

  puff = 1. + .35 * uSend + .3 * uPoke + .22 * uKey + .15 * uPing;
  float smile = max(uSent, smoothstep(.1, .5, uPoke));
  float low = 1. - uAwake, perk = max(uPing, uWait * .8);
  float sway = uDragX * .5, sag = .1 * uDragY + .05 * uBreath;
  fins = vec4(-.02 + .5 * low + .1 * uSent - .04 * perk + sway + sag, .62 + .45 * low - .55 * max(perk, uSend) + sway + sag,
    -.02 + .5 * low + .1 * uSent - .04 * perk - sway + sag, .12 + .8 * low - .1 * perk - sway + sag);
  // A fin flops out with ease, but the head stops it on the way in.
  fins = max(fins, fins * .25);
  fins.yw += uSent * .5 * sin(uTime * 14.) * vec2(1., -1.);
  float beat = sin(uFlow * 5.);
  pawR = vec3(.46, .075 + .07 * uKey * sat(beat), .42);
  pawL = mix(vec3(-.46, .075 + .07 * uKey * sat(-beat), .42), vec3(-.74 - .04 * sin(uTime * 3.), .52, .4), uWait);
  // Both paws up for joy.
  float cheer = .1 * uSent * sin(uTime * 14.);
  pawR = mix(pawR, vec3(.84, .5 + cheer, .3), uSent);
  pawL = mix(pawL, vec3(-.84, .5 - cheer, .3), uSent);

  float a = uLookX * .42, e = -uLookY * .2 + .05 * low, r = uDragX * .1 + uWait * .08 + .05 * uPoke * sin(uTime * 38.);
  headI = mat3(cos(r), sin(r), 0., -sin(r), cos(r), 0., 0., 0., 1.);
  headI = mat3(cos(a), 0., -sin(a), 0., 1., 0., sin(a), 0., cos(a)) * mat3(1., 0., 0., 0., cos(e), sin(e), 0., -sin(e), cos(e)) * headI;
  headR = transpose(headI);
  headAt = vec3(uLookX * .05, .02 * uBreath - .05 * low + .02 * uSend, 0.);

  vec3 ro, rd; camera(p, ro, rd);
  float sy = 1. - 1.2 * uSquash; vec3 sc = vec3(sqrt(sy), 1. / sy, sqrt(sy));
  ro.y -= uHop; ro *= sc; rd = normalize(rd * sc);
  ro = headR * (ro - NECK - headAt) + NECK; rd = headR * rd;
  vec3 key = headR * normalize(vec3(-.5, .85, .75)), fill = headR * normalize(vec3(.8, .1, .5)), back = headR * normalize(vec3(.3, .6, -.75));

  // Smaller pictures get thicker strands, then none.
  float F = min(125., .42 / uPx), fine = smoothstep(.03, .008, uPx);
  vec3 sum = vec3(0.); float clear = 1., t = 7.2;
  int steps = 0;
  for (int hit = 0; hit < 5 && clear > .03; hit++) {
    float d = 1.;
    for (; steps < 64; steps++) { d = map(ro + rd * t); if (d < .002) break; t += max(d * .95, .006); if (t > 10.2) break; }
    if (d >= .002) break;
    vec3 q = ro + rd * t; int me = part;
    vec3 n = normalAt(q, .006); map(q);
    float ao = 1., w = .5;
    for (int i = 1; i < 4; i++) { float h = .06 * float(i); ao -= (h - map(q + n * h)) * w * 5.; w *= .6; }
    ao = clamp(ao, .12, 1.);
    float sh = 1., k = .05;
    if (dot(n, key) > -.25) for (int i = 0; i < 8; i++) { float g = map(q + n * .02 + key * k); sh = min(sh, .5 + 7. * g / k * .5); k += clamp(g, .035, .15); if (sh < 0.) break; }
    sh = smoothstep(0., 1., sh);
    map(q); d = 0.;
    float wild = noise(q * 13.);
    float nv = sat(-dot(n, rd));
    vec3 comb = headR * vec3(uDragX * .9, -.55, 0.) + (vec3(wild, noise(q.zxy * 9. + 4.), .5) - .5) * (1. + 3. * uKey + 3. * uPoke);
    comb *= 1. - .8 * uSend;
    for (int i = 0; i < 16; i++) {
      float L = pile, h = max(1. + d / L, 0.);
      vec3 s = q - n * (d + L) - comb * h * h * L;
      if (part == FIN) s = finSpace(s) + 3.; else if (part >= BODY) s = bodySpace(s);
      float seam; vec3 base = cloth(q, s, n, seam);
      bool fur = part != DARK && part != PLATE;
      float v = noise(s * F * (fur ? 1. : 1.6));
      v = mix(.62, sat((v - .22) * 1.8), fine);
      v *= (.72 + .5 * wild) * (1. - .8 * seam);
      float cov = h > 1.2 ? 0. : h < .12 ? 1. : smoothstep(-.18, .18, v - h);
      if (cov > 0.) {
        float nl = dot(n, key);
        float dif = sat(nl * .8 + .2) * sh;
        vec3 light = vec3(1.75, 1.7, 1.6) * dif + (vec3(.24, .27, .36) + .26 * dot(n, headR * vec3(0., 1., 0.))) * ao + vec3(.2, .28, .5) * sat(dot(n, fill)) * ao;
        float root = fur ? mix(.5, 1.1, h) : mix(.8, 1.05, h);
        vec3 c = base * light * root * (1. - .5 * seam);
        vec3 mid = normalize(key - rd);
        c += (base + .06) * .55 * pow(sat(dot(n, mid)), 7.) * sh * h * (fur ? 1. : .25);
        // Light caught by the tips at the outline.
        c += (base * 1.3 + .05) * pow(1. - nv, 2.5) * h * (.5 + 1.2 * sat(dot(n, back) + .3)) * (fur ? 1. : .4);
        float eye = part == DARK || part == PLATE ? beads(q.xy - vec2(uLookX * .035, uLookY * .03), uBlink, smile, low) : 9.;
        if (part == DARK) {
          vec2 g = vec2(abs(q.x - uLookX * .035) - .195, q.y - .725 - uLookY * .03);
          float open = (1. - uBlink) * (1. - smile);
          float deep = sat(-eye / .09);
          // A bead: dark rim, light that gathers low, one window high.
          vec3 glass = mix(hex(0x0a7fd0), hex(0x5fe6ff), smoothstep(0., .45, deep)) * (1. + .5 * uSend);
          glass += hex(0xa8f6ff) * .55 * smoothstep(.09, .0, length(g - vec2(.0, -.045)));
          vec2 lamp = vec2(q.x - uLookX * .035 - sign(q.x) * .195 + .038, g.y - .028);
          glass += 1.6 * smoothstep(.028, .018, length(lamp * vec2(1., .8)));
          c = mix(c, mix(hex(0x6fe6ff) * 1.1, glass, open), cover(eye));
        }
        c += hex(0x2fa8ff) * .35 * exp(-max(eye, 0.) * 18.) * (1. - .8 * uBlink) * (1. + uSend);
        // The message charges the wool: a glow that climbs from the field to the crest.
        if (fur) {
          float charge = uSend * mix(.55, .95, h) * (.12 + bump((q.y - mod(uFlow * .7, 3.) + .7) * 3.2));
          c += (base * 1.1 + (base.b > base.r ? vec3(.0, .2, .25) : vec3(.12, .05, .0))) * charge;
        }
        sum += c * cov * clear; clear *= 1. - cov;
      }
      if (clear < .03) break;
      float st = clamp(L * .15 / max(nv, .05), L * .15, L * .5);
      t += max(st, d * .9); q = ro + rd * t; d = map(q);
      if (d > .014) break;
      if (part != me || i == 6) { me = part; n = normalAt(q, .006); map(q); }
    }
  }
  float A = 1. - clear;
  if (A < .004) return col;
  return over(col, tone(sum / A), clear < .03 ? 1. : A);
}
`,
} satisfies OptimusBlob;
