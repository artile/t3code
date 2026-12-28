/** What a blob knows of the world. `BlobMotion` turns it into smooth numbers for its drawing. */
export type BlobMood = "listening" | "typing" | "sending" | "sent";

/** One frame of life. 0..1 unless said. Every blob draws from these numbers alone. */
export interface BlobState {
  /** Seconds he has lived. Stands still while he sleeps and with reduced motion. */
  time: number;
  /** Seconds that run up to 5x faster while the reader types or the message goes out. */
  flow: number;
  /** -1..1, slow. */
  breath: number;
  /** 1 = eyes shut. */
  blink: number;
  /** -1..1 each; x to the right, y up. The caret is below him, so y is under 0 while he reads. */
  lookX: number;
  lookY: number;
  /** -1..1 each: the inertia of the head. Soft parts trail behind by this much. */
  dragX: number;
  dragY: number;
  typing: number;
  /** Jumps to 1 on a key stroke, gone in 0.2 s. */
  key: number;
  /** Grows while the message leaves, holds until it is out. */
  send: number;
  /** The joy after it: up at once, gone in about 2 s. */
  sent: number;
  /** Cards wait for the reader. Holds while they do. */
  wait: number;
  /** Jumps to 1 when a card arrives, gone in 1 s. */
  ping: number;
  /** Jumps to 1 when the reader clicks him, gone in 0.6 s. */
  poke: number;
  /** 0 = not here yet, 1 = all of him is here. */
  arrive: number;
  /** 0 = asleep, a still picture. */
  awake: number;
  /** Height over the floor in scene units, 0..0.35. */
  hop: number;
  /** -0.3..0.3: over 0 flat and wide, under 0 tall and thin. */
  squash: number;
}

interface Spring {
  x: number;
  v: number;
}

/** The sound of it has the same length. */
const ARRIVE_SECONDS = 1;
const TAU = Math.PI * 2;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const toward = (from: number, to: number, dt: number, seconds: number) =>
  to + (from - to) * Math.exp(-dt / seconds);

function pull(spring: Spring, target: number, stiffness: number, damping: number, dt: number) {
  const steps = Math.max(1, Math.ceil(dt / 0.008));
  const step = dt / steps;
  for (let index = 0; index < steps; index += 1) {
    spring.v += (stiffness * (target - spring.x) - damping * spring.v) * step;
    spring.x += spring.v * step;
  }
}

export class BlobMotion {
  mood: BlobMood = "listening";
  waiting = false;
  reduced = false;
  /** Where to look, -1..1. `null`: at the reader, with small glances of his own. */
  target: { readonly x: number; readonly y: number } | null = null;
  readonly state: BlobState = {
    time: 0,
    flow: 0,
    breath: 0,
    blink: 0,
    lookX: 0,
    lookY: 0,
    dragX: 0,
    dragY: 0,
    typing: 0,
    key: 0,
    send: 0,
    sent: 0,
    wait: 0,
    ping: 0,
    poke: 0,
    arrive: 0,
    awake: 1,
    hop: 0,
    squash: 0,
  };

  private readonly look = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 } };
  private readonly drag = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 } };
  private readonly body: Spring = { x: 0, v: 0 };
  private readonly air: Spring = { x: 0, v: 0 };
  private joy = 0;
  private blinkAt = 1.6;
  private blinkClock = -1;
  private glance = { x: 0, y: 0, until: 0 };
  private asleep = false;
  private coming = false;
  private breathPhase = 0;

  constructor(seed = 0) {
    this.state.time = seed * 1.7;
    this.breathPhase = seed * 0.37;
    this.blinkAt = this.state.time + 1 + Math.random() * 3;
  }

  private get lively() {
    const { key, ping, poke, sent, hop, typing, send } = this.state;
    return Math.max(key, ping, poke, sent, hop, typing, send) > 0.02;
  }
  /** Frames per second that this moment needs; 0 = the picture stands still. */
  get pace(): number {
    if (this.asleep && this.state.awake < 0.004) return 0;
    if (this.coming && this.state.arrive < 1) return 60;
    return this.lively || Math.abs(this.look.x.v) + Math.abs(this.look.y.v) > 0.6 ? 60 : 30;
  }

  /** He comes together out of the field. */
  appear() {
    this.coming = true;
  }
  sleep() {
    this.asleep = true;
  }
  wake() {
    this.asleep = false;
  }
  setMood(mood: BlobMood) {
    if (mood === this.mood) return;
    this.mood = mood;
    if (mood === "sending") this.body.v += 2.2;
    if (mood !== "sent") return;
    this.joy = 1;
    if (this.reduced) return;
    this.air.v = 2.5;
    this.body.v -= 3.2;
  }
  setWaiting(waiting: boolean, arrived: boolean) {
    this.waiting = waiting;
    if (!arrived || this.reduced) return;
    this.state.ping = 1;
    this.air.v = Math.max(this.air.v, 1.5);
    this.body.v -= 2;
  }
  stroke() {
    if (this.reduced) return;
    this.state.key = 1;
    this.body.v += 0.55;
  }
  poke() {
    if (this.reduced) return;
    this.state.poke = 1;
    this.body.v += 3.6;
  }

  update(dt: number) {
    const s = this.state;
    if (this.reduced) {
      // One still picture for each state.
      Object.assign(s, { breath: 0, blink: 0, dragX: 0, dragY: 0, key: 0, ping: 0, poke: 0 });
      Object.assign(s, { hop: 0, squash: 0, awake: 1, arrive: 1, time: 1, flow: 1 });
      s.typing = this.mood === "typing" ? 1 : 0;
      s.send = this.mood === "sending" ? 1 : 0;
      s.sent = this.mood === "sent" ? 1 : 0;
      s.wait = this.waiting ? 1 : 0;
      s.lookX = this.mood === "typing" ? (this.target?.x ?? 0) : 0;
      s.lookY = this.mood === "typing" ? -0.7 : 0;
      return s;
    }
    if (this.coming) s.arrive = Math.min(1, s.arrive + dt / ARRIVE_SECONDS);
    s.awake = toward(s.awake, this.asleep ? 0 : 1, dt, this.asleep ? 0.55 : 0.12);
    s.typing = toward(s.typing, this.mood === "typing" ? 1 : 0, dt, 0.16);
    s.send = toward(
      s.send,
      this.mood === "sending" ? 1 : 0,
      dt,
      this.mood === "sending" ? 0.14 : 0.2,
    );
    s.wait = toward(s.wait, this.waiting ? 1 : 0, dt, 0.4);
    this.joy = Math.max(0, this.joy - dt / 2.2);
    s.sent = toward(s.sent, this.joy > 0.25 ? 1 : 0, dt, this.joy > 0.25 ? 0.07 : 0.3);
    s.key = toward(s.key, 0, dt, 0.09);
    s.ping = toward(s.ping, 0, dt, 0.32);
    s.poke = toward(s.poke, 0, dt, 0.2);
    s.time += dt * s.awake;
    s.flow += dt * s.awake * (1 + 2 * s.typing + 4 * s.send);

    this.breathPhase += dt * s.awake * (0.24 + 0.1 * s.typing);
    s.breath = Math.sin(this.breathPhase * TAU) * s.awake;

    if (this.target === null && s.time > this.glance.until) {
      const home = Math.random() < 0.55;
      // A waiting card is to the left of him, in the list.
      const side = this.waiting && Math.random() < 0.5 ? -0.85 : Math.random() * 1.3 - 0.65;
      this.glance = {
        x: home ? 0 : side,
        y: home ? 0 : Math.random() * 0.6 - 0.25,
        until: s.time + (home ? 1.6 : 0.7) + Math.random() * 2.4,
      };
    }
    const aim = this.asleep ? { x: 0, y: -0.35 } : (this.target ?? this.glance);
    const up = this.mood === "sending" || s.sent > 0.4 ? 0.45 : clamp(aim.y, -1, 1);
    const before = { x: this.look.x.x, y: this.look.y.x };
    pull(this.look.x, s.sent > 0.4 ? 0 : clamp(aim.x, -1, 1), 95, 15, dt);
    pull(this.look.y, up, 95, 15, dt);
    s.lookX = this.look.x.x;
    s.lookY = this.look.y.x;
    if (dt > 0) {
      pull(this.drag.x, clamp(((before.x - s.lookX) / dt) * 0.3, -1, 1), 120, 9, dt);
      pull(this.drag.y, clamp(((before.y - s.lookY) / dt - this.air.v) * 0.3, -1, 1), 120, 9, dt);
    }
    s.dragX = clamp(this.drag.x.x, -1, 1);
    s.dragY = clamp(this.drag.y.x, -1, 1);

    if (this.air.x > 0 || this.air.v > 0) {
      this.air.v -= 13 * dt;
      this.air.x += this.air.v * dt;
      if (this.air.x <= 0) {
        this.body.v += Math.min(3, -this.air.v * 1.3);
        this.air.x = 0;
        // Two hops for a sent message.
        this.air.v = this.joy > 0.7 ? 1.7 : 0;
      }
    }
    s.hop = clamp(this.air.x, 0, 0.35);
    pull(this.body, 0.05 * s.send + 0.05 * (1 - s.awake), 210, 11, dt);
    s.squash = clamp(this.body.x + 0.012 * s.breath, -0.3, 0.3);

    if (this.blinkClock < 0 && s.time > this.blinkAt) this.blinkClock = 0;
    if (this.blinkClock >= 0) {
      this.blinkClock += dt / 0.19;
      if (this.blinkClock >= 1) {
        this.blinkClock = -1;
        this.blinkAt = s.time + (Math.random() < 0.2 ? 0.12 : 2.4 + Math.random() * 3.8);
      }
    }
    const lid = this.blinkClock < 0 ? 0 : Math.sin(Math.PI * this.blinkClock) ** 0.6;
    s.blink = Math.max(lid, 1 - s.awake, s.poke > 0.35 ? 1 : 0);
    return s;
  }
}
