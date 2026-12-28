import type { OptimusBlob } from "../blob";

export default {
  id: "jelly",
  name: "Желе",
  march: true,
  glsl: `
const vec3 KEY = vec3(-.46, .74, .49);

/** From the scene into his own still space: hop, squash, waves, turn. */
vec3 body(vec3 p) {
  p.y -= uHop;
  float s = uSquash * 1.25;
  p.y /= 1. - s;
  float h = sat(p.y / 1.7);
  // The key stroke is a ring that climbs from the floor and dies at the crest.
  float ring = 4. * uKey * (1. - uKey) * exp(-pow((p.y - 1.9 * (1. - uKey)) / .24, 2.));
  float roll = sin(p.y * 5.2 - uFlow * 4.6) * (.006 + .02 * uTyping + .016 * uSend) * smoothstep(0., .5, p.y);
  p.xz /= 1. + s * (.95 - .75 * h) + .085 * ring + s * .5 * sin(p.y * 4.2 + .6) + roll * .8;
  p.x -= uDragX * .2 * h * h + roll;
  p.y -= uDragY * .06 * h;
  p.xz = rot(uLookX * .4 * smoothstep(-.1, .5, p.y)) * p.xz;
  p.yz = rot(uLookY * .2 * h) * p.yz;
  return p;
}

/** Face plate: a shield between the cheek guards. Its top rises to the nose, a keel runs down it. */
float plate(vec3 q) {
  float d = sdBox(q.xy - vec2(0., .4), vec2(.36, .32), .08);
  d = smax(d, dot(vec2(q.x, q.y - .73), vec2(.42, .907)), .05);
  float keel = smoothstep(.12, .05, q.x + .05 * (q.y - .4));
  float lip = smoothstep(.03, .0, abs(q.y - .33 - .3 * q.x)) * (1. - keel);
  return extrude(d, q.z - .42 + q.x * .34 + .1 * (q.y - .4) - .05 * keel + .025 * lip, .2, .07);
}

float dome, milky;
/** The mass of the head without its small parts. */
float core(vec3 p) {
  dome = sdEllipsoid(p - vec3(0., .9, -.03), vec3(.64, .64, .57));
  return smin(dome, sdBox(p - vec3(0., .45, -.02), vec3(.68, .45, .47), .28), .3);
}
float shape(vec3 p) {
  vec3 q = vec3(sqrt(p.x * p.x + 4e-4), p.yz);
  float d = core(p);
  // The melted foot.
  d = smin(d, sdEllipsoid(p - vec3(0., .13, .02), vec3(.74, .17, .6)), .3);
  // Each part is measured only where it can be the nearest.
  milky = 1.;
  if (q.z > -.1 && q.y < 1.05) {
    // Cheek guards, in front of the plate.
    vec3 g = q - vec3(.45 + .12 * (.4 - q.y), .4, .3);
    g.xz = rot(-.5) * g.xz;
    d = smin(d, sdBox(g, vec3(.13, .36, .24), .12), .1);
  }
  if (q.z > 0. && q.y > .55) {
    // Brow and eye sockets.
    d = smin(d, sdCapsule(q, vec3(.05, 1.01, .52), vec3(.42, 1.11, .37), .075), .1);
    d = smax(d, -sdEllipsoid(q - vec3(.28, .85, .68), vec3(.26, .15, .2)), .1);
  }
  if (q.y > .85) {
    // Crest: a wedge that lies on the forehead and stands up over the top.
    float crest = smax(dome - .1, q.x - .075 - .13 * sat((p.y - .98) / .6), .07);
    d = smin(d, smax(crest, max(1.03 - p.y, -.1 - p.z), .1), .035);
  }
  if (q.x > .36) {
    // Ears and fins; the fins shake like horns.
    float ear = sdEllipsoid(q - vec3(.68, .74, .04), vec3(.17, .23, .24));
    float up = sat((q.y - .75) / .9), side = sign(p.x);
    q.x += up * up * (side * uDragX * .22 - uSquash * .5 - .1 * (1. - uAwake) - side * (.012 + .03 * uTyping * (.4 + uKey)) * sin(uFlow * 6.));
    float fin = sdHorn(q * vec3(1., 1., .75), vec3(.71, .78, 0.), vec3(.77, 1.5 + .07 * uPing - .05 * (1. - uAwake), -.03), .15, .085);
    d = smin(d, smin(ear, fin, .1), .06);
  } else if (q.z > 0. && q.y < 1.) {
    d = smin(d, milky = plate(q), .035);
  }
  return smax(d, -p.y, .07);
}
float map(vec3 p) { return shape(body(p)); }

/** The room he shines back: windows on the left, a strip light on the right, a pale sky. */
vec3 room(vec3 r) {
  vec2 w = r.xy / max(r.z + .35, .05);
  float window = smoothstep(.06, -.06, sdBox(w - vec2(-.7, .95), vec2(.42, .46), .14)) * step(-.3, r.z);
  float strip = smoothstep(.2, -.2, sdBox(w - vec2(1.4, .55), vec2(.25, .8), .2)) * step(-.3, r.z);
  float tall = smoothstep(.12, -.12, sdBox(w - vec2(-1.15, .2), vec2(.24, .75), .15)) * step(-.3, r.z);
  return vec3(1.) * (window * 13. + tall * 6.) + vec3(.75, .88, 1.) * strip * 3.5 + vec3(.4, .5, .65) * smoothstep(-.2, 1., r.y) * .5;
}

vec4 blob(vec2 p) {
  if (abs(p.x) > 1.3 || p.y > 2.04) return vec4(0.);
  vec3 ro, rd; camera(p, ro, rd);
  // Light through him on the floor: red near, violet far, with a dark contact.
  vec4 col = vec4(0.);
  float air = 1. + uHop * 1.6;
  float r = length((p - vec2(.05, -.03)) / vec2(1., .13) / vec2(1. + uHop * .5, air));
  float spill = exp(-r * r * 2.6) * (.62 + .3 * uSend) / air;
  col = over(col, mix(vec3(1., .16, .24), vec3(.34, .3, 1.), smoothstep(.55, 1.3, r)), spill);
  col = over(col, vec3(.25, .0, .1), .5 * exp(-pow(length(p / vec2(.8, .035)), 4.)) * sat(1. - uHop * 5.));
  if (abs(p.x) > 1.12 || p.y < -.16) return col;

  float edge, t = march(ro, rd, 7.65, 9.6, 76, edge);
  if (t < 0.) return col;
  vec3 pos = ro + rd * t, n = normalAt(pos, .003), v = -rd;
  vec3 bent = refract(rd, n, 1. / 1.3);
  vec3 q = body(pos), dir = body(pos + bent * .2) - q;
  dir = normalize(dir);
  vec3 lk = normalize(vec3(-.4, .8, .42));

  float smile = max(uSent, smoothstep(0., .5, uPoke));
  float wake = .35 + .65 * uAwake;
  float front = mix(-.35, 2., uSend);
  vec3 sum = vec3(0.), through = vec3(1.), skin = vec3(0.);
  float ds = .105, s = ds * (.4 + .2 * hash21(gl_FragCoord.xy)), milk0 = 0.;
  for (int i = 0; i < 9; i++) {
    vec3 a = q + dir * s;
    float d = -shape(a), milk = smoothstep(.03, -.03, milky);
    if (d < -.05) break;
    float part = sat(d / ds + .5);
    d = max(d, 0.);
    float lit = max(.3 - core(a + lk * .3), 0.) * .8 + d * .4;
    float red = smoothstep(.78, .42, a.y + .1 * sin(a.x * 5. + 1.)) * (1. - milk);
    vec3 absorb = mix(mix(vec3(12.5, 6., .3), vec3(.3, 11., 7.5), red), vec3(2.6, 1.3, .5), milk);
    if (i == 0) { skin = exp(-absorb * .09); milk0 = milk; }
    float dense = mix(.8, 4.5, milk);
    vec3 e = vec3(abs(a.x) - .27, a.y - .86, a.z - .4);
    vec3 light = vec3(4.6) * exp(-absorb * (lit * .75 + .16)) * (.5 + 1.9 * sat(-dot(a - vec3(0., .8, 0.), lk)));
    light += vec3(.08, .75, 1.) * 1.5 * exp(-dot(e, e) * 18.) * (1. - .75 * uBlink) * wake;
    float rise = smoothstep(front + .1, front - .25, a.y) * uSend;
    light += mix(vec3(.15, .65, 1.), vec3(1., .4, .25), red) * rise * (1.1 + 2.6 * pow(.5 + .5 * sin(a.y * 6. - uFlow * 5.), 3.));
    float o = 1. - exp(-dense * ds * part);
    sum += through * light * o;
    through *= exp(-(absorb * .5 + dense) * ds * part);
    s += ds;
  }
  // What is thin lets the room through.
  vec3 c = (sum + through * vec3(.6, .7, .9)) * mix(.9 + .15 * dot(n, lk), .72 + .42 * dot(n, lk), milk0);
  // The light that came in at the top left gathers at the far side.
  c += skin * (.55 * pow(sat(dot(n, vec3(.55, -.62, .56))), 3.) + .35 * pow(1. - sat(dot(n, v)), 2.5)) * (1. - .7 * milk0);

  // Air bubbles, in two sheets under the surface.
  for (int i = 0; i < 2; i++) {
    float z = .3 - .3 * float(i), k = (z - q.z) / min(dir.z, -.2);
    if (k < .02) continue;
    vec2 g = (q + dir * k).xy * (5.5 + 1.5 * float(i)) + float(i) * 7.3, id = floor(g);
    vec2 h = hash22(id);
    float rad = .05 + .13 * h.x * h.x, b = length(fract(g) - .3 - .4 * h) / rad;
    if (hash21(id + 3.) < .5 || b > 1.) continue;
    vec2 m = (fract(g) - .3 - .4 * h) / rad;
    c += c * (.8 * smoothstep(.4, 1., b) - .25) + vec3(.7, .85, 1.) * .5 * smoothstep(.45, .1, length(m - vec2(-.35, .4)));
  }

  // The eyes burn inside, on a plane under the surface.
  float k = (.4 - q.z) / min(dir.z, -.2);
  vec2 e = (q + dir * max(k, 0.)).xy - vec2(uLookX * .05, .86 + uLookY * .035);
  float soft = .048 * (1. - .75 * max(uBlink, smile));
  float eye = sdEye(vec2(abs(e.x) - .275, e.y + (abs(e.x) - .275) * .13), vec2(.147, .086 + .014 * uPing) - soft, uBlink, smile) - soft;
  c = mix(c, mix(vec3(.45, 1.6, 2.6), vec3(3.4, 4.6, 5.), smoothstep(.0, -.05, eye)) * wake, smoothstep(.012, -.012, eye) * step(0., q.z));

  // The lamp in the crest: amber while a card waits, white when the message is out.
  e = (q + dir * .12).xy - vec2(0., 1.31);
  float lamp = dot(e * vec2(1.4, .75), e) * 75.;
  lamp = exp(-lamp * lamp) * smoothstep(.0, .2, q.z);
  c = mix(c, vec3(2.6, 1.05, .06) * (.75 + .3 * sin(uTime * 2.4) + uPing), sat(lamp * 1.3 * max(uWait, uPing)));
  c = mix(c, vec3(2.5, 4., 4.6), sat(lamp * uSent) * .8);
  float fres = .04 + .96 * pow(1. - sat(dot(n, v)), 5.);
  // No window in the eye sockets: it reads as a second pair of eyes.
  vec2 w = (vec2(abs(q.x), q.y) - vec2(.3, .72)) / vec2(.33, .25);
  c += (room(reflect(rd, n)) * fres * 1.6 + min(gloss(n, v, normalize(KEY), .16) * .6, 4.)) * (1. - exp(-dot(w, w) * dot(w, w)));
  return over(col, tone(c), edge);
}
`,
} satisfies OptimusBlob;
