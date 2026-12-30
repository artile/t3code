/// <reference types="node" />
// oxlint-disable effecttsgo/node-builtin-import -- standalone node:test suite outside Effect runtime
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  computeClearanceScale,
  computeSplashBaseSize,
  OPTIMUS_MARK_PATHS,
  OPTIMUS_SILHOUETTE_PATH,
  sampleMarkOpacity,
  sampleScrimOpacity,
  sampleSmoothScale,
  sampleSmoothTimeline,
  SPLASH_BASE_DURATION_MS,
  SPLASH_DIP_END_T,
  SPLASH_DIP_SCALE,
  SPLASH_MAX_CLEARANCE_SCALE,
  SPLASH_MIN_CLEARANCE_SCALE,
} from "./curve.ts";

NodeTest.describe("optimus-desk isolated splash proto curve", () => {
  NodeTest.it(
    "keeps smooth C1 dip 1.00 -> 0.76 and monotonic accelerating zoom with zero velocity kinks",
    () => {
      const finalScale = 20;
      NodeAssert.equal(sampleSmoothScale(0, finalScale), 1);
      NodeAssert.ok(
        Math.abs(sampleSmoothScale(SPLASH_DIP_END_T, finalScale) - SPLASH_DIP_SCALE) < 1e-9,
      );
      NodeAssert.ok(Math.abs(sampleSmoothScale(1, finalScale) - finalScale) < 1e-9);

      // Pre-dip [0, 0.51] decreases smoothly.
      let prev = sampleSmoothScale(0, finalScale);
      for (let i = 1; i <= 50; i++) {
        const t = (i / 50) * SPLASH_DIP_END_T;
        const cur = sampleSmoothScale(t, finalScale);
        NodeAssert.ok(cur <= prev + 1e-9, `dip should decrease at t=${t}`);
        prev = cur;
      }

      // Zoom [0.51, 1.0] increases with strictly monotonic velocity (zero sawtooth deceleration kinks).
      const steps = 100;
      let prevVelocity = -1;
      let prevScale = sampleSmoothScale(SPLASH_DIP_END_T, finalScale);
      const dt = (1 - SPLASH_DIP_END_T) / steps;
      for (let i = 1; i <= steps; i++) {
        const t = SPLASH_DIP_END_T + i * dt;
        const cur = sampleSmoothScale(t, finalScale);
        const velocity = (cur - prevScale) / dt;
        NodeAssert.ok(cur > prevScale, `zoom should increase at t=${t}`);
        NodeAssert.ok(
          velocity >= prevVelocity - 1e-6,
          `zoom velocity dropped at t=${t.toFixed(3)}: ${velocity.toFixed(3)} < ${prevVelocity.toFixed(3)}`,
        );
        prevScale = cur;
        prevVelocity = velocity;
      }
    },
  );

  NodeTest.it("computes safe viewport clearance scales well below legacy 46x", () => {
    const phone = computeClearanceScale(390, 844);
    const desktop = computeClearanceScale(1440, 900);
    NodeAssert.equal(computeSplashBaseSize(390), 97.5);
    NodeAssert.ok(phone >= SPLASH_MIN_CLEARANCE_SCALE && phone <= SPLASH_MAX_CLEARANCE_SCALE);
    NodeAssert.ok(desktop >= SPLASH_MIN_CLEARANCE_SCALE && desktop <= SPLASH_MAX_CLEARANCE_SCALE);
    NodeAssert.ok(phone < 30, "phone clearance scale should avoid 46x GPU blowup");
  });

  NodeTest.it("keeps scrim/mark opacity fades bounded and generates dense WAAPI timelines", () => {
    NodeAssert.equal(SPLASH_BASE_DURATION_MS, 510);
    NodeAssert.equal(sampleScrimOpacity(0), 1);
    NodeAssert.equal(sampleScrimOpacity(0.62), 1);
    NodeAssert.equal(sampleScrimOpacity(1), 0);
    NodeAssert.equal(sampleMarkOpacity(0), 1);
    NodeAssert.equal(sampleMarkOpacity(0.81), 1);
    NodeAssert.equal(sampleMarkOpacity(1), 0);

    const timeline = sampleSmoothTimeline(20, 48);
    NodeAssert.equal(timeline.length, 49);
    NodeAssert.equal(timeline[0]!.t, 0);
    NodeAssert.equal(timeline.at(-1)!.t, 1);
    NodeAssert.ok(OPTIMUS_SILHOUETTE_PATH.startsWith("M6 8"));
    NodeAssert.equal(OPTIMUS_MARK_PATHS.length, 8);
  });

  NodeTest.it("proto/splash/index.html has zero inline scripts for PAGE_CSP compliance", () => {
    const html = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "index.html"), "utf8");
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    NodeAssert.ok(scripts.length >= 2);
    for (const [, attrs, body] of scripts) {
      NodeAssert.match(attrs ?? "", /\bsrc="/);
      NodeAssert.equal((body ?? "").trim(), "");
    }
  });
});
