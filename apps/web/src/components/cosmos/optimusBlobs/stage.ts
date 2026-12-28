import { observeResize } from "~/lib/observeResize";
import type { Flock, OptimusBlob } from "./blob";
import {
  BALL_VERTEX,
  GLSL_BALL_MAIN,
  GLSL_MAIN,
  GLSL_MARCH,
  glslHead,
  SCENE,
  uniformName,
} from "./glsl";
import { BlobMotion, type BlobState } from "./motion";

/**
 * One loop and one WebGL2 context for every blob on the page. Each is drawn into a shared canvas
 * and copied to its own, so ten of them still cost one context. Nothing runs while the page is
 * hidden, he is out of view, or he sleeps.
 */
const KEYS = Object.keys(new BlobMotion().state) as (keyof BlobState)[];
const VERTEX = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;
const ATLAS_WIDTH = 2048;
const ATLAS_HEIGHT = 4096;

interface Program {
  readonly handle: WebGLProgram;
  readonly vertex: WebGLShader;
  readonly fragment: WebGLShader;
  uniforms: Map<string, WebGLUniformLocation | null> | null;
  failed: boolean;
}

interface Job {
  readonly host: BlobHost;
  readonly program: Program;
  readonly balls: Program | null;
  readonly x: number;
  readonly y: number;
}

class Painter {
  readonly canvas = document.createElement("canvas");
  readonly gl: WebGL2RenderingContext | null;
  private readonly plain: WebGLVertexArrayObject | null = null;
  private readonly balls: WebGLVertexArrayObject | null = null;
  private readonly buffer: WebGLBuffer | null = null;
  private readonly programs = new Map<string, Program>();
  private readonly parallel: { readonly COMPLETION_STATUS_KHR: number } | null = null;

  constructor() {
    this.gl = this.canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      premultipliedAlpha: true,
    });
    this.parallel = this.gl?.getExtension("KHR_parallel_shader_compile") ?? null;
    if (this.gl !== null) {
      this.plain = this.gl.createVertexArray();
      this.balls = this.gl.createVertexArray();
      this.buffer = this.gl.createBuffer();
      this.gl.bindVertexArray(this.balls);
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffer);
      this.gl.enableVertexAttribArray(0);
      this.gl.vertexAttribPointer(0, 4, this.gl.FLOAT, false, 0, 0);
    }
    this.canvas.addEventListener("webglcontextlost", () => {
      painter = null;
      for (const host of hosts) host.dirty = true;
    });
  }

  /** The program; without `uniforms` while the driver still compiles it. */
  program(gl: WebGL2RenderingContext, blob: OptimusBlob, balls = false): Program {
    const name = balls ? `${blob.id} balls` : blob.id;
    let program = this.programs.get(name);
    if (program === undefined) {
      const compile = (kind: number, source: string) => {
        const shader = gl.createShader(kind)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        return shader;
      };
      const handle = gl.createProgram();
      const vertex = compile(gl.VERTEX_SHADER, balls ? BALL_VERTEX : VERTEX);
      const fragment = compile(
        gl.FRAGMENT_SHADER,
        glslHead(KEYS) +
          (blob.march ? GLSL_MARCH : "") +
          blob.glsl +
          (balls ? GLSL_BALL_MAIN : GLSL_MAIN),
      );
      gl.attachShader(handle, vertex);
      gl.attachShader(handle, fragment);
      gl.linkProgram(handle);
      program = { handle, vertex, fragment, uniforms: null, failed: false };
      this.programs.set(name, program);
    }
    if (program.uniforms !== null || program.failed) return program;
    if (
      this.parallel !== null &&
      !gl.getProgramParameter(program.handle, this.parallel.COMPLETION_STATUS_KHR)
    )
      return program;
    if (!gl.getProgramParameter(program.handle, gl.LINK_STATUS)) {
      program.failed = true;
      if (!gl.isContextLost())
        console.error(
          `Blob ${name}: ${gl.getShaderInfoLog(program.fragment) || gl.getProgramInfoLog(program.handle)}`,
        );
      return program;
    }
    program.uniforms = new Map(
      [...KEYS.map(uniformName), "uOrigin", "uPx"].map((name) => [
        name,
        gl.getUniformLocation(program.handle, name),
      ]),
    );
    return program;
  }

  private use(program: Program, state: BlobState, px: number) {
    const gl = this.gl!;
    gl.useProgram(program.handle);
    for (const key of KEYS)
      gl.uniform1f(program.uniforms!.get(uniformName(key)) ?? null, state[key]);
    gl.uniform1f(program.uniforms!.get("uPx") ?? null, px);
  }

  draw({ host, program, balls, x, y }: Job) {
    const gl = this.gl!;
    const { width, height } = host;
    const { state } = host.motion;
    const px = SCENE.width / width;
    gl.viewport(x, y, width, height);
    gl.scissor(x, y, width, height);
    gl.bindVertexArray(this.plain);
    this.use(program, state, px);
    gl.uniform2f(
      program.uniforms!.get("uOrigin") ?? null,
      -SCENE.width / 2 - x * px,
      -SCENE.below - y * px,
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (balls === null || host.flock === null) return;
    const flock = host.flock(state, px);
    gl.bindVertexArray(this.balls);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, flock.balls, gl.STREAM_DRAW, 0, flock.count * 4);
    this.use(balls, state, px);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.POINTS, 0, flock.count);
    gl.disable(gl.BLEND);
  }
}

let painter: Painter | null = null;
const hosts = new Set<BlobHost>();
let frame = 0;
let last = 0;

function flush(changed: readonly BlobHost[]) {
  painter ??= new Painter();
  const gl = painter.gl;
  if (gl === null) return;
  const ready: Job[] = [];
  let x = 0;
  let y = 0;
  let row = 0;
  let wide = 0;
  for (const host of changed) {
    const program = painter.program(gl, host.blob);
    const balls = host.blob.flock ? painter.program(gl, host.blob, true) : null;
    if (program.uniforms === null || balls?.uniforms === null) {
      host.dirty = !program.failed && !balls?.failed;
      continue;
    }
    if (x > 0 && x + host.width > ATLAS_WIDTH) {
      x = 0;
      y += row;
      row = 0;
    }
    if (y + host.height > ATLAS_HEIGHT) {
      host.dirty = true;
      continue;
    }
    ready.push({ host, program, balls, x, y });
    x += host.width;
    wide = Math.max(wide, x);
    row = Math.max(row, host.height);
  }
  if (ready.length === 0) return;
  const { canvas } = painter;
  const high = y + row;
  if (
    canvas.width < wide ||
    canvas.height < high ||
    canvas.width * canvas.height > wide * high * 3
  ) {
    canvas.width = wide;
    canvas.height = high;
  }
  gl.enable(gl.SCISSOR_TEST);
  for (const job of ready) painter.draw(job);
  for (const { host, x: left, y: bottom } of ready)
    host.show((context) =>
      context.drawImage(
        canvas,
        left,
        canvas.height - bottom - host.height,
        host.width,
        host.height,
        0,
        0,
        host.width,
        host.height,
      ),
    );
}

function tick(now: number) {
  frame = 0;
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const changed: BlobHost[] = [];
  let running = false;
  for (const host of hosts) {
    if (!host.visible) continue;
    if (host.advance(dt, now)) changed.push(host);
    if (host.dirty || host.pace > 0) running = true;
  }
  if (changed.length > 0) flush(changed);
  if (running || changed.some((host) => host.dirty)) start();
}
function start() {
  if (frame !== 0 || document.hidden) return;
  if (performance.now() - last > 200) last = performance.now();
  frame = requestAnimationFrame(tick);
}
const onVisibility = () => start();

/** Sharper than this shows no difference on a soft body, and costs the square of it. */
const MAX_DENSITY = 1.6;

export class BlobHost {
  readonly motion: BlobMotion;
  width = 0;
  height = 0;
  visible = true;
  dirty = true;
  /** Called once, when the first picture is there. */
  onReady: (() => void) | null = null;
  private readonly contexts: readonly CanvasRenderingContext2D[];
  private readonly stops: (() => void)[] = [];
  flock: Flock | null;
  private clock = 0;
  private quietSince = performance.now();
  private slow = 0;
  private quality = 1;

  /** Several canvases show the same picture, for a look at him on dark and on light. */
  constructor(
    readonly canvases: readonly HTMLCanvasElement[],
    public blob: OptimusBlob,
    private readonly options: { readonly sleepAfter?: number; readonly seed?: number } = {},
  ) {
    this.motion = new BlobMotion(options.seed);
    this.flock = blob.flock?.() ?? null;
    this.contexts = canvases.map((canvas) => canvas.getContext("2d")!);
    const seen = new Set<Element>();
    const view = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries)
        if (isIntersecting) seen.add(target);
        else seen.delete(target);
      this.visible = seen.size > 0;
      if (this.visible) this.refresh();
    });
    for (const canvas of canvases) view.observe(canvas);
    this.stops.push(
      observeResize(canvases[0]!, () => this.resize()),
      () => view.disconnect(),
    );
    if (hosts.size === 0) document.addEventListener("visibilitychange", onVisibility);
    hosts.add(this);
    this.resize();
  }

  dispose() {
    for (const stop of this.stops) stop();
    hosts.delete(this);
    if (hosts.size === 0) document.removeEventListener("visibilitychange", onVisibility);
  }

  get pace() {
    return this.motion.reduced ? 0 : this.motion.pace;
  }

  setBlob(blob: OptimusBlob) {
    if (blob === this.blob) return;
    this.blob = blob;
    this.flock = blob.flock?.() ?? null;
    this.quality = 1;
    this.resize();
  }

  /** Something happened: he wakes, and a still picture is drawn again. */
  refresh() {
    const now = performance.now();
    // After a rest the graphics chip may be free again.
    if (this.quality < 1 && now - this.quietSince > 5_000) {
      this.quality = 1;
      this.slow = 0;
      this.resize();
    }
    this.quietSince = now;
    this.motion.wake();
    if (this.motion.reduced) this.dirty = true;
    start();
  }

  private resize() {
    const box = this.canvases[0]!;
    const density = Math.min(MAX_DENSITY, window.devicePixelRatio || 1) * this.quality;
    this.width = Math.min(ATLAS_WIDTH, Math.round(box.clientWidth * density));
    this.height = Math.round((this.width * SCENE.height) / SCENE.width);
    if (this.width === 0) return;
    this.dirty = true;
    start();
  }

  advance(dt: number, now: number): boolean {
    if (this.width === 0) return false;
    if (now - this.quietSince > (this.options.sleepAfter ?? 60_000)) this.motion.sleep();
    const { pace } = this;
    this.clock += dt;
    if (!this.dirty && (pace === 0 || this.clock < 1 / pace - 0.004)) return false;
    // A slow graphics chip gets a smaller picture before it gets fewer of them.
    if (pace === 60 && dt < 0.1) {
      this.slow = this.slow * 0.96 + dt * 0.04;
      if (this.slow > 0.024 && this.quality > 0.8) {
        this.quality *= 0.8;
        this.slow = 0;
        this.resize();
      }
    }
    this.motion.update(Math.min(0.05, this.clock));
    this.clock = 0;
    this.dirty = false;
    return true;
  }

  show(draw: (context: CanvasRenderingContext2D) => void) {
    for (const context of this.contexts) {
      const { canvas } = context;
      if (canvas.width !== this.width || canvas.height !== this.height) {
        canvas.width = this.width;
        canvas.height = this.height;
      }
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, this.width, this.height);
      draw(context);
    }
    this.onReady?.();
    this.onReady = null;
  }

  /** The picture at a given state, now. For still pictures and checks. */
  still(state: Partial<BlobState>) {
    Object.assign(this.motion.state, state);
    flush([this]);
  }
}
