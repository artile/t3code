/**
 * The sounds of Optimus, made in the browser: no files. All notes are on one pentatonic scale, so
 * any two of them at once still fit. The way of the plush team on our landing page.
 */
export const OPTIMUS_VOICES = [
  { id: "beads", name: "Намистини" },
  { id: "droid", name: "Робот" },
  { id: "glass", name: "Скло" },
  { id: "off", name: "Без звуку" },
] as const;
export type OptimusVoice = (typeof OPTIMUS_VOICES)[number]["id"];

/** What he does that can be heard. */
export type OptimusCue = "arrive" | "key" | "send" | "sent" | "failed" | "poke" | "leave";

const SCALE = [0, 2, 4, 7, 9];
/** Step `n` of the scale over the note `base` (MIDI number), in hertz. */
const pitch = (base: number, n: number) =>
  440 * 2 ** ((base + 12 * Math.floor(n / 5) + SCALE[((n % 5) + 5) % 5]! - 69) / 12);
const between = (low: number, high: number) => low + Math.random() * (high - low);

/** Levels that make the sets sound about equally loud. */
const LOUD = { beads: 1, droid: 2.4, glass: 1.4 } as const;

interface Tone {
  readonly type?: OscillatorType;
  readonly attack?: number;
  /** The pitch at its end. */
  readonly to?: number;
  /** Depth and speed of a wobble in the pitch. */
  readonly wobble?: readonly [number, number];
}

/** Draws the cues on an audio clock. It knows no page, so a test can render it offline. */
export class OptimusSynth {
  private readonly out: GainNode;
  private loud = 1;
  private readonly noise: AudioBuffer;

  constructor(private readonly context: BaseAudioContext) {
    const limit = context.createDynamicsCompressor();
    limit.threshold.value = -18;
    limit.ratio.value = 5;
    this.out = context.createGain();
    this.out.gain.value = 0.9;
    this.out.connect(limit).connect(context.destination);
    // A small soft room, so that dry clicks sit together.
    const { sampleRate } = context;
    const room = context.createBuffer(2, sampleRate * 0.6, sampleRate);
    for (const side of [0, 1]) {
      const data = room.getChannelData(side);
      for (let i = 0; i < data.length; i += 1)
        data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 3.4;
    }
    const echo = context.createConvolver();
    echo.buffer = room;
    const wet = context.createGain();
    wet.gain.value = 0.14;
    this.out.connect(wet).connect(echo).connect(limit);
    this.noise = context.createBuffer(1, sampleRate, sampleRate);
    const hiss = this.noise.getChannelData(0);
    for (let i = 0; i < hiss.length; i += 1) hiss[i] = Math.random() * 2 - 1;
  }

  private bus(at: number, level: number, pan: number) {
    const gain = this.context.createGain();
    gain.gain.value = level * this.loud;
    const side = this.context.createStereoPanner();
    side.pan.setValueAtTime(pan, at);
    gain.connect(side).connect(this.out);
    return { into: gain };
  }

  private tone(at: number, hz: number, length: number, level: number, into: AudioNode, tone: Tone) {
    const oscillator = this.context.createOscillator();
    const envelope = this.context.createGain();
    oscillator.type = tone.type ?? "sine";
    oscillator.frequency.setValueAtTime(hz, at);
    if (tone.to) oscillator.frequency.exponentialRampToValueAtTime(tone.to, at + length * 0.9);
    if (tone.wobble) {
      const wobble = this.context.createOscillator();
      const depth = this.context.createGain();
      depth.gain.value = hz * tone.wobble[0];
      wobble.frequency.value = tone.wobble[1];
      wobble.connect(depth).connect(oscillator.frequency);
      wobble.start(at);
      wobble.stop(at + length + 0.1);
    }
    envelope.gain.setValueAtTime(0.0001, at);
    envelope.gain.exponentialRampToValueAtTime(level, at + (tone.attack ?? 0.004));
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + length + 0.06);
    oscillator.connect(envelope).connect(into);
    oscillator.start(at);
    oscillator.stop(at + length + 0.08);
  }

  /** Air: filtered noise that moves from one pitch to another. */
  private air(at: number, length: number, level: number, from: number, to: number, sharp = 0.9) {
    const source = this.context.createBufferSource();
    const filter = this.context.createBiquadFilter();
    const envelope = this.context.createGain();
    source.buffer = this.noise;
    filter.type = "bandpass";
    filter.Q.value = sharp;
    filter.frequency.setValueAtTime(from, at);
    filter.frequency.exponentialRampToValueAtTime(to, at + length);
    envelope.gain.setValueAtTime(0.0001, at);
    envelope.gain.exponentialRampToValueAtTime(level * this.loud, at + length * 0.35);
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + length);
    source.connect(filter).connect(envelope).connect(this.out);
    source.start(at, Math.random() * 0.4);
    source.stop(at + length + 0.02);
  }

  /** One bead that meets another. */
  private bead(at: number, hz: number, level: number, pan = between(-0.5, 0.5)) {
    const { into } = this.bus(at, level, pan);
    this.tone(at, hz, 0.018, 0.9, into, { type: "triangle", attack: 0.001 });
    this.tone(at, hz * 2.76, 0.01, 0.3, into, { attack: 0.001 });
  }

  private bell(at: number, hz: number, length: number, level: number, pan = 0) {
    const { into } = this.bus(at, level, pan);
    this.tone(at, hz, length, 0.8, into, {});
    this.tone(at, hz * 2.01, length * 0.6, 0.18, into, {});
    this.tone(at, hz * 5.4, 0.05, 0.12, into, {});
  }

  private wood(at: number, hz: number, length: number, level: number, pan = 0) {
    const { into } = this.bus(at, level, pan);
    this.tone(at, hz, length, 0.9, into, {});
    this.tone(at, hz * 3.93, 0.04, 0.25, into, {});
  }

  /** A short word of a small robot: the pitch slides, a second voice rides on it. */
  private chirp(at: number, from: number, to: number, length: number, level: number) {
    const { into } = this.bus(at, level, 0);
    this.tone(at, from, length, 0.55, into, {
      type: "triangle",
      to,
      attack: 0.008,
      wobble: [0.025, 28],
    });
    this.tone(at, from * 1.5, length * 0.8, 0.16, into, { to: to * 1.5, attack: 0.01 });
  }

  /** Many beads in `length` seconds. `gather` over 1: few at first, more to the end. */
  private shower(at: number, length: number, count: number, level: number, gather: number) {
    for (let i = 0; i < count; i += 1) {
      const t = ((i + Math.random()) / count) ** (1 / gather);
      this.bead(at + t * length, pitch(86, Math.floor(between(0, 9))), level * (0.4 + 0.6 * t));
    }
  }

  play(voice: Exclude<OptimusVoice, "off">, cue: OptimusCue, at: number) {
    this.loud = LOUD[voice];
    if (voice === "beads") this.beads(cue, at);
    else if (voice === "droid") this.droid(cue, at);
    else this.glass(cue, at);
  }

  private beads(cue: OptimusCue, at: number) {
    if (cue === "arrive") {
      this.shower(at, 0.85, 34, 0.1, 1.9);
      this.air(at, 0.85, 0.05, 500, 2400);
      this.wood(at + 0.9, pitch(57, 0), 0.12, 0.3);
      this.wood(at + 1.02, pitch(57, 4), 0.2, 0.22);
    } else if (cue === "key") {
      this.bead(at, pitch(84, Math.floor(between(0, 6))), 0.08);
    } else if (cue === "send") {
      for (let i = 0; i < 16; i += 1) this.bead(at + 0.028 * i, pitch(76, i), 0.05 + 0.004 * i);
      this.air(at, 0.5, 0.09, 400, 3200);
    } else if (cue === "sent") {
      this.shower(at, 0.2, 9, 0.07, 1);
      [2, 4, 7].forEach((n, i) => this.wood(at + 0.1 * i, pitch(69, n), 0.16, 0.2));
    } else if (cue === "failed") {
      this.wood(at, pitch(57, 2), 0.16, 0.3);
      this.wood(at + 0.17, pitch(57, -1), 0.28, 0.3);
    } else if (cue === "poke") {
      this.shower(at, 0.16, 8, 0.09, 1);
      this.wood(at, pitch(69, 0), 0.08, 0.2);
      this.wood(at + 0.09, pitch(69, 3), 0.1, 0.18);
    } else {
      this.shower(at, 0.35, 14, 0.07, 0.6);
      this.air(at, 0.35, 0.05, 2000, 500);
    }
  }

  private droid(cue: OptimusCue, at: number) {
    if (cue === "arrive") {
      const { into } = this.bus(at, 0.12, 0);
      this.tone(at, 70, 0.8, 0.8, into, { type: "sawtooth", to: 210, attack: 0.25 });
      this.air(at, 0.8, 0.07, 300, 1800, 2);
      this.chirp(at + 0.86, pitch(69, 0), pitch(69, 4), 0.11, 0.16);
      this.chirp(at + 1.02, pitch(69, 4), pitch(69, 6), 0.18, 0.15);
    } else if (cue === "key") {
      const { into } = this.bus(at, 0.035, 0);
      this.tone(at, pitch(81, Math.floor(between(0, 5))), 0.022, 0.8, into, { type: "square" });
    } else if (cue === "send") {
      this.chirp(at, pitch(57, 2), pitch(81, 2), 0.42, 0.13);
      this.air(at, 0.45, 0.08, 500, 2600, 2);
    } else if (cue === "sent") {
      this.chirp(at, pitch(76, 0), pitch(76, 2), 0.08, 0.15);
      this.chirp(at + 0.12, pitch(76, 3), pitch(76, 2), 0.08, 0.14);
      this.chirp(at + 0.24, pitch(76, 3), pitch(76, 6), 0.18, 0.16);
    } else if (cue === "failed") {
      this.chirp(at, pitch(64, 4), pitch(64, 1), 0.2, 0.17);
      this.chirp(at + 0.26, pitch(64, 1), pitch(64, -3), 0.34, 0.17);
    } else if (cue === "poke") {
      for (let i = 0; i < 4; i += 1)
        this.chirp(at + 0.085 * i, pitch(81, 3 - (i % 2)), pitch(81, 5 - (i % 2)), 0.05, 0.12);
    } else this.chirp(at, pitch(69, 4), pitch(57, 2), 0.3, 0.12);
  }

  private glass(cue: OptimusCue, at: number) {
    if (cue === "arrive") {
      this.air(at, 0.9, 0.04, 900, 4200, 1.4);
      [0, 2, 4, 5, 7].forEach((n, i) =>
        this.bell(at + 0.16 * i, pitch(64, n), 0.5, 0.08 + 0.015 * i, i * 0.15 - 0.3),
      );
      this.bell(at + 0.95, pitch(64, 10), 0.9, 0.13);
    } else if (cue === "key") {
      this.bell(at, pitch(88, Math.floor(between(0, 5))), 0.06, 0.03, between(-0.3, 0.3));
    } else if (cue === "send") {
      [0, 1, 2, 3, 4, 5, 6, 7].forEach((n, i) =>
        this.bell(at + 0.05 * i, pitch(72, n), 0.22, 0.07),
      );
      this.air(at, 0.5, 0.05, 800, 5000, 1.4);
    } else if (cue === "sent") {
      this.bell(at, pitch(76, 2), 0.35, 0.13);
      this.bell(at + 0.13, pitch(76, 5), 0.8, 0.14);
    } else if (cue === "failed") {
      this.bell(at, pitch(64, 3), 0.35, 0.16);
      this.bell(at + 0.2, pitch(64, 1), 0.6, 0.16);
    } else if (cue === "poke") {
      [5, 7, 6, 8].forEach((n, i) => this.bell(at + 0.07 * i, pitch(76, n), 0.14, 0.08));
    } else [7, 5, 2].forEach((n, i) => this.bell(at + 0.09 * i, pitch(69, n), 0.3, 0.08));
  }
}

const VOICE_KEY = "t3:optimus-voice";
export function storedVoice(): OptimusVoice {
  try {
    const stored = window.localStorage.getItem(VOICE_KEY);
    return OPTIMUS_VOICES.find(({ id }) => id === stored)?.id ?? "beads";
  } catch {
    return "beads";
  }
}
export function storeVoice(voice: OptimusVoice) {
  try {
    window.localStorage.setItem(VOICE_KEY, voice);
  } catch {}
}

/** Fast typing stays a patter. */
const KEY_GAP_MS = 45;
let live: { readonly context: AudioContext; readonly synth: OptimusSynth } | null = null;
let lastKey = 0;
let rest: ReturnType<typeof setTimeout> | undefined;

export function playOptimus(cue: OptimusCue, voice = storedVoice()) {
  if (voice === "off" || typeof AudioContext === "undefined") return;
  // The browser keeps sound back before the first key or click, and would play it all late.
  if (!navigator.userActivation.hasBeenActive) return;
  if (cue === "key") {
    const now = performance.now();
    if (now - lastKey < KEY_GAP_MS) return;
    lastKey = now;
  }
  if (live === null) {
    const context = new AudioContext({ latencyHint: "interactive" });
    live = { context, synth: new OptimusSynth(context) };
  }
  const { context, synth } = live;
  // An open audio device costs power, so it closes when he is quiet.
  clearTimeout(rest);
  rest = setTimeout(() => void context.suspend().catch(() => {}), 8_000);
  const play = () => synth.play(voice, cue, context.currentTime + 0.01);
  if (context.state === "running") play();
  else void context.resume().then(play, () => {});
}
