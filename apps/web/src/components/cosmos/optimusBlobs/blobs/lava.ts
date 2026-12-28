import type { OptimusBlob } from "../blob";

export default {
  id: "lava",
  name: "Лава",
  march: true,
  glsl: `
/** Thickness of the glass. */
const float WALL = .045;
/** Drops of wax: place and radius. The first RED are red, the rest blue. */
const int DROPS = 7, RED = 4;
vec4 drop[DROPS];
float heat, tip, bead, finTop, crestTop, capLow, pool;
int part;

float visor(vec3 p) {
  float y = p.y - .835;
  return sdBox(vec2(p.x, y - abs(p.x) * .15 * smoothstep(-.1, .1, y)), vec2(.46, .12), .07);
}
/** The mask over his mouth; its top edge rises to a nose. */
float plate(vec3 p) {
  float x = abs(p.x), y = p.y;
  float d = smax(y - .705 + max(x - .07, 0.) * .5, x - .31, .05);
  return smax(d, max(.262 - y, dot(vec2(x, .4 - y), vec2(.9, .43)) - .27), .04);
}
float glass(vec3 p) {
  vec3 q = vec3(abs(p.x), p.yz);
  vec3 j = p; j.xz *= 1. + .17 * smoothstep(.7, .2, p.y);
  float d = smin(sdEllipsoid(p - vec3(0., .93, 0.), vec3(.6, .5, .54)), sdBox(j - vec3(0., .62, 0.), vec3(.55, .42, .46), .2), .15);
  // Far parts are skipped where they cannot be the nearest.
  if (p.z > 0. && d < .12) {
    float e = d;
    d = smax(d, -max(visor(p), -e - .06), .05);
    d = smin(d, smax(e - .03 - .045 * sat(1. - (q.x - .13) * 9.), plate(p), .05), .02);
  }
  if (p.y > .8 || d > .08) d = smin(d, sdHorn(p, vec3(0., 1.03, .47), vec3(0., 1.42, .24), .1, .13), .03);
  if (q.x < .4 && d < .06) return d;
  float ear = extrude(length(q.yz - vec2(.78, 0.)) - .19, q.x - .6, .13, .05);
  float fin = sdHorn(q, vec3(.695, .74, 0.), vec3(.77, 1.5, -.03), .13, .1);
  return smin(d, smin(ear, fin, .05), .03);
}
float base(vec3 p) {
  float r = length(p.xz);
  return min(extrude(r - .56 + .5 * p.y, p.y - .085, .085, .03), length(vec2(r - .465, p.y - .195)) - .038);
}
float map(vec3 p) { return min(glass(p), p.y > .4 ? p.y - .24 : base(p)); }

/** x: distance to the wax, y: 1 = red, 0 = blue. */
vec2 wax(vec3 p) {
  float red = p.y - pool - .03 * sin(p.x * 7. + uFlow * .5) - .02 * sin(p.z * 9. - uFlow * .4), x = abs(p.x), blue = max(capLow - p.y + .05 * sin(p.x * 5. - uFlow * .33) + .02 * sin(p.z * 7. + uFlow * .4), x - .6);
  for (int i = 0; i < DROPS; i++) {
    float d = length((p - drop[i].xyz) * vec3(1., .86, 1.)) - drop[i].w;
    if (i < RED) red = smin(red, d, .16); else blue = smin(blue, d, .16);
  }
  blue = min(blue, max(.62 - x, min(p.y - finTop + (x - .75) * (x - .75) * 9., length(vec2(x - .765, p.y - bead)) - .09 * smoothstep(0., .3, uKey) + .03)));
  float c = sdCapsule(p, vec3(0., 1.0, .5), vec3(0., 1.42, .24), .115);
  blue = max(blue, .025 - c);
  red = min(max(red, x - .57), max(c, p.y - crestTop + p.x * p.x * 9.));
  return vec2(smin(blue, red, .02), smoothstep(-.012, .012, blue - red));
}
/** The wax, held a little off the glass; it fills the narrow tubes. */
vec2 inside(vec3 p, float g) {
  vec2 w = wax(p); float x = abs(p.x);
  float tube = max(smoothstep(.56, .66, x), smoothstep(.17, .12, x) * smoothstep(.98, 1.08, p.y));
  return vec2(smax(w.x, g + WALL + mix(.022, .003, tube), mix(.08, .02, tube)), w.y);
}
float inside(vec3 p) { return inside(p, glass(p)).x; }

/** The window of the room on the glass: a bent bar. n is the normal, r from..to, angle from..to. */
float arc(vec3 n, vec2 r, vec2 a) {
  float l = length(n.xy), t = atan(n.y, -n.x);
  return smoothstep(.02, .0, max(max(r.x - l, l - r.y), max(a.x - t, t - a.y) * l)) * step(0., n.z);
}

void live() {
  float a = uAwake, go = sat(uSend + uSent * .6);
  heat = a * (.8 + .06 * uBreath + .22 * uTyping + .1 * uKey + .7 * uSend + .5 * uSent + .2 * uPing);
  tip = a * sat(1.2 * uSend + .8 * uSent + .6 * uPing + uWait * (.35 + .25 * sin(uTime * 2.4)));
  finTop = mix(.84, 1.2 + .05 * sin(uFlow * .5) + .12 * uWait + .12 * uTyping + .3 * uPing + .3 * go, a);
  bead = mix(1.5, finTop, uKey * uKey);
  crestTop = mix(1.32, 1.4 + .03 * uBreath + .2 * go + .1 * uTyping, a);
  capLow = mix(1.6, 1.16 - .05 * uTyping, a);
  pool = mix(.52, .34 - .04 * go, a);
  for (int i = 0; i < DROPS; i++) {
    float f = float(i), h = hash11(f * 7.3 + 1.), red = i < RED ? 1. : 0.;
    float c = fract(uFlow * (.035 + .025 * h) + f * .381);
    // Up, a rest under the crest, down again.
    float y = smoothstep(.05, .5, c) - smoothstep(.58, 1., c);
    float s = (i & 1) == 0 ? 1. : -1.;
    vec3 at = vec3(s * (.3 + .16 * h) + .05 * sin(uFlow * .3 + f), mix(.3, 1.2, y), .12 + .2 * hash11(f + 3.));
    at.y = mix(at.y, 1.12 + .1 * h, .75 * uSend);
    at.x *= 1. - .5 * uSend;
    at.y = mix(.3 + .08 * h, at.y, a);
    at += vec3(uDragX * .1 + .03 * sin(uTime * 38. + f) * uPoke, uDragY * .08 - uHop * .3, 0.);
    drop[i] = vec4(at, mix(.075, .175, h) * mix(.8, 1., red));
  }
}

vec4 blob(vec2 p) {
  // The soft shade on the floor, and the light he throws on it.
  float near = 1. - uHop * 2.;
  vec4 col = vec4(0., 0., 0., .42 * near * exp(-pow(length((p + vec2(0., .035)) / vec2(.62, .06)), 2.)));
  if (abs(p.x) > 1.25) return col;
  live();
  vec2 body = (p - vec2(0., .8 + uHop)) / vec2(.62, .6), top = p - vec2(0., 1.36 + uHop);
  float fade = smoothstep(1.25, .85, abs(p.x)) * smoothstep(2.05, 1.75, p.y);
  col = over(col, vec3(.25, .4, 1.), exp(-dot(body, body)) * .16 * heat * fade);
  col = over(col, vec3(1., .4, .15), .42 * tip * exp(-11. * dot(top, top)) * fade);
  if (abs(p.x) > 1. || p.y > 1.7 + uHop || (abs(p.x) > .68 && p.y < .48 + uHop)) return col;

  vec3 ro, rd; camera(p, ro, rd);
  // The lamp is stiff: turn the ray, not the lamp.
  float sy = 1. - uSquash * .4, k = sqrt(sy);
  vec3 size = vec3(k, 1. / sy, k);
  mat2 yaw = rot(uLookX * .3), tilt = rot(uDragX * .05 - uLookX * .02 + .025 * sin(uTime * 34.) * uPoke), nod = rot(uLookY * .07);
  ro.y -= uHop; ro *= size; rd = normalize(rd * size);
  ro.xy = tilt * ro.xy; rd.xy = tilt * rd.xy;
  ro.yz = nod * ro.yz; rd.yz = nod * rd.yz;
  ro.xz = yaw * ro.xz; rd.xz = yaw * rd.xz;
  float edge, t = march(ro, rd, 7.6, 9.6, 64, edge);
  if (t < 0.) return col;
  if (edge == 1.) { t += map(ro + rd * t); t += map(ro + rd * t); }
  vec3 pos = ro + rd * t, n = normalAt(pos, .0015);
  // Room directions, for the lights that stay in place.
  vec3 w = n; w.xz = w.xz * yaw;
  vec3 l = normalize(vec3(-.5, .75, .6));
  float fres = pow(1. - sat(-dot(n, rd)), 3.);

  if (base(pos) < glass(pos)) {
    float rr = length(pos.xz);
    vec3 c;
    if (pos.y > .172) {
      c = hex(0xe01818) * (.12 + 1.1 * sat(dot(w, l)) + .35 * heat * sat(.6 + w.y)) + .8 * arc(w, vec2(.62, .74), vec2(.9, 1.9));
    } else {
      float a = atan(pos.x, pos.z), grain = noise(vec2(a * 3., pos.y * 260.));
      float band = .1 + .8 * exp(-pow((w.x + .42) * 3.6, 2.)) + .45 * exp(-pow((w.x - .55) * 5., 2.)) + .3 * sat(w.y);
      c = hex(0xb8c0cc) * band * (.75 + .5 * grain) + hex(0xff4a28) * .25 * heat * smoothstep(.06, .17, pos.y);
      c *= smoothstep(-.03, .05, pos.y);
    }
    return over(col, tone(c), edge);
  }

  // Through the glass to the liquid.
  vec3 q = pos, dir = refract(rd, n, .9);
  float gap = 1., s = .02;
  for (int i = 0; i < 10; i++) { float d = glass(q + dir * s) + WALL; gap = min(gap, d); if (d < 0.) break; s += d + .0015; }
  float wet = sat(1. - gap / uPx);
  float vis = pos.z > 0. ? visor(pos) : 1., pl = pos.z > 0. ? plate(pos) : 1.;

  vec3 liquid = vec3(0.);
  if (wet > 0. && pl > -.012) {
    vec3 a = q + dir * s;
    float u = .004, hit = 0., close = 1., at = 0.;
    vec2 m = vec2(1.);
    for (int i = 0; i < 26; i++) {
      vec3 x = a + dir * u;
      float g = glass(x);
      m = inside(x, g);
      if (m.x < .002) { hit = 1.; break; }
      if (m.x < close) { close = m.x; at = u; }
      if (g + WALL > .01 || u > 1.3) break;
      u += max(m.x * .85, .003);
    }
    // Close to the edge of the wax he still counts as hit, in part.
    if (hit == 0.) { hit = sat(1. - close / uPx); if (hit > 0.) { u = at; m = wax(a + dir * u); } }
    vec3 x = a + dir * u;
    float low = exp(-max(x.y - .22, 0.) * 8.) * heat;
    vec3 deep = mix(hex(0x06155e), hex(0x1238d0), exp(-dot(x.xy - vec2(0., .75), x.xy - vec2(0., .75)) * 3.)) * (.3 + .8 * heat);
    deep = mix(deep, hex(0xff4a2a), .7 * sat(low));
    liquid = deep;
    if (hit > 0.) {
      vec2 e = vec2(1, -1) * .004;
      vec3 g = normalize(e.xyy * inside(x + e.xyy) + e.yyx * inside(x + e.yyx) + e.yxy * inside(x + e.yxy) + e.xxx * inside(x + e.xxx));
      vec3 body = mix(hex(0x1546f0), hex(0xf01c14), m.y);
      vec3 hot = mix(hex(0x3f9bff), hex(0xff8a2a), m.y);
      float up = sat(.5 - .5 * g.y), face = sat(-dot(g, dir));
      vec3 c = body * (.22 + .75 * sat(dot(g, l)) + .45 * heat * face * face) + hot * heat * (1.1 * up * up + .35 * low) + hot * pow(1. - face, 3.) * .5 * heat + hex(0xff7a30) * m.y * tip * 1.3 * smoothstep(1.05, 1.45, x.y);
      liquid = mix(deep, c, hit * exp(-u * 1.1));
    }
  }

  // The visor is smoked glass; his eyes are two bright drops behind it.
  float smoke = smoothstep(.012, -.012, vis);
  liquid = mix(liquid, liquid * vec3(.05, .07, .12) + hex(0x050a24), smoke * .93);
  if (vis < .05) {
    vec3 x = pos + dir * .05;
    vec2 e = vec2(abs(x.x - uLookX * .05) - .215, x.y - .845 - uLookY * .03);
    e.y += .006 * sin(e.x * 18. + uFlow * 1.6) + e.x * .07;
    float d = sdEye(e, vec2(.11, .078), uBlink, max(uSent, smoothstep(0., .5, uPoke)));
    vec3 glow = hex(0x3fc4ff);
    liquid += glow * (.5 * exp(-max(d, 0.) * 22.)) * smoke * (.15 + .85 * uAwake) * (1. - .6 * uBlink);
    liquid = mix(liquid, mix(hex(0xeafdff) * 2.6, glow * 1.4, smoothstep(-.03, .0, d)) * mix(.45, 1. + .4 * uSend, uAwake), cover(d) * smoke);
  }

  // Clear glass: thin where you look through, thick and bright at the rim.
  vec3 rim = mix(hex(0x9cc4ff), hex(0xffffff), fres) * (.35 + .5 * fres) ;
  vec3 c = mix(rim, liquid, wet);
  float alpha = mix(.55 + .4 * fres, 1., wet);
  if (pl < .03) {
    // Frosted glass shows the wax behind it only as soft colour.
    vec2 m = wax(vec3(pos.xy, .25));
    vec3 behind = mix(hex(0x5f8cff), hex(0xff6a4a), m.y * smoothstep(.2, -.05, m.x));
    vec3 f = hex(0xdfe8f6) * (.2 + .75 * sat(dot(w, l))) + behind * .35 * heat;
    float slot = sdBox(vec2(pos.x, abs(pos.y - .37) - .035), vec2(.12, .009), .009);
    f *= 1. - .6 * smoothstep(.006, -.004, slot);
    c = mix(c, f, smoothstep(.012, -.012, pl)); alpha = mix(alpha, 1., smoothstep(.012, -.012, pl));
  }
  c += hex(0xbfdcff) * fres * .3;
  float shine = (arc(w, vec2(.6, .73), vec2(-.1, 1.05)) + .7 * arc(w, vec2(.8, .86), vec2(2.7, PI))) * smoothstep(.03, .08, vis) * smoothstep(0., .02, pl) * mix(1., smoothstep(.88, 1., pos.y), step(.62, abs(pos.x))) * mix(smoothstep(1.2, 1.32, pos.y), 1., smoothstep(.15, .17, abs(pos.x)));
  // Its foot stands in the ring, so no page shows through there.
  float foot = smoothstep(.36, .24, pos.y);
  alpha = mix(alpha, 1., foot); c = mix(c, hex(0xc02a30), foot * (1. - wet) * .7);
  c += shine * .9;
  return over(col, tone(c), edge * max(alpha, sat(shine)));
}
`,
} satisfies OptimusBlob;
