import { useEffect, useRef } from "react";

/**
 * 1:1 port of `Gradely/Views/SnowfallView.swift`:
 * 42 deterministic SplitMix64 snowflakes drifting behind the top of Today
 * (and QR sign-in) while ChristmasSeason is active.
 * Purely decorative: no hit testing, hidden from assistive tech, disabled
 * when `prefers-reduced-motion: reduce` is enabled, and paused when hidden.
 */

interface Flake {
  x: number;
  phase: number;
  diameter: number;
  speed: number;
  sway: number;
  swaySpeed: number;
  opacity: number;
}

const MASK_64 = 0xffff_ffff_ffff_ffffn;

class SplitMix64 {
  private state: bigint;

  constructor(seed: number) {
    this.state = (BigInt(seed) * 0x9e37_79b9_7f4a_7c15n) & MASK_64;
  }

  nextUnit(): number {
    this.state = (this.state + 0x9e37_79b9_7f4a_7c15n) & MASK_64;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK_64;
    z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK_64;
    z = (z ^ (z >> 31n)) & MASK_64;
    return Number(z >> 11n) / 9007199254740992; // [0, 1)
  }

  inRange(min: number, max: number): number {
    return min + this.nextUnit() * (max - min);
  }
}

const FLAKES: readonly Flake[] = Array.from({ length: 42 }, (_, seed) => {
  const rng = new SplitMix64(seed + 1);
  return {
    x: rng.inRange(0, 1),
    phase: rng.inRange(0, 1),
    diameter: rng.inRange(2, 5),
    speed: rng.inRange(18, 40),
    sway: rng.inRange(4, 14),
    swaySpeed: rng.inRange(0.4, 1.1),
    opacity: rng.inRange(0.45, 0.9),
  };
});

export function SnowfallOverlay() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (motionQuery.matches) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let lastDrawMs = 0;
    let width = 0;
    let height = 0;

    const syncSize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    syncSize();
    const resizeObserver = new ResizeObserver(syncSize);
    if (canvas.parentElement) {
      resizeObserver.observe(canvas.parentElement);
    }

    const renderFrame = (nowMs: number) => {
      rafId = window.requestAnimationFrame(renderFrame);
      if (document.visibilityState !== "visible" || motionQuery.matches) return;
      // Match SwiftUI TimelineView(.animation(minimumInterval: 1 / 30))
      if (nowMs - lastDrawMs < 31) return;
      lastDrawMs = nowMs;

      if (width <= 0 || height <= 0) return;
      ctx.clearRect(0, 0, width, height);

      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      const rgb = isDark ? "255, 255, 255" : "158, 176, 204";
      const t = nowMs / 1000;

      for (const flake of FLAKES) {
        const travel = height + flake.diameter * 2;
        const y = ((flake.phase * travel + t * flake.speed) % travel) - flake.diameter;
        const x =
          flake.x * width + Math.sin(t * flake.swaySpeed + flake.phase * Math.PI * 2) * flake.sway;

        ctx.fillStyle = `rgba(${rgb}, ${flake.opacity.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, flake.diameter / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
    };
  }, []);

  return (
    <div className="snowfall-layer" aria-hidden="true">
      <canvas ref={canvasRef} className="snowfall-canvas" />
    </div>
  );
}
