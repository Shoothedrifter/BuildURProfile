import { useEffect, useRef } from "react";

interface BinaryStream {
  x: number;
  y: number;
  speed: number;
  depth: 0 | 1 | 2;
  length: number;
  cellHeight: number;
  glyphs: string[];
  mutateTimer: number;
  hue: "slate" | "violet" | "cyan";
  active: boolean;
  cooldown: number;
}

const DEPTH_CONFIG = [
  { fontSize: 11, speedMin: 18, speedMax: 32, alpha: 0.22, cell: 17 },
  { fontSize: 13, speedMin: 32, speedMax: 56, alpha: 0.34, cell: 19 },
  { fontSize: 15, speedMin: 48, speedMax: 82, alpha: 0.44, cell: 21 }
] as const;

const FONT_STACK = `"SFMono-Regular", ui-monospace, Consolas, "Liberation Mono", monospace`;

function randomBit(): string {
  return Math.random() > 0.5 ? "1" : "0";
}

function makeStream(x: number, height: number, scatter = true): BinaryStream {
  const roll = Math.random();
  const depth: 0 | 1 | 2 = roll < 0.44 ? 0 : roll < 0.84 ? 1 : 2;
  const cfg = DEPTH_CONFIG[depth];
  const length = depth === 0 ? 10 + Math.floor(Math.random() * 14)
    : depth === 1 ? 12 + Math.floor(Math.random() * 16)
      : 8 + Math.floor(Math.random() * 14);
  const hueRoll = Math.random();
  const hue: BinaryStream["hue"] = depth === 0
    ? (hueRoll < 0.72 ? "slate" : "violet")
    : (hueRoll < 0.45 ? "violet" : hueRoll < 0.78 ? "slate" : "cyan");
  const glyphs = Array.from({ length }, randomBit);
  const trailSpan = length * cfg.cell;
  return {
    x,
    y: scatter ? Math.random() * (height + trailSpan) - trailSpan * 0.4 : -Math.random() * height * 0.45,
    speed: cfg.speedMin + Math.random() * (cfg.speedMax - cfg.speedMin),
    depth,
    length,
    cellHeight: cfg.cell,
    glyphs,
    mutateTimer: 0.08 + Math.random() * 0.26,
    hue,
    active: scatter ? Math.random() < 0.68 : true,
    cooldown: scatter && Math.random() >= 0.68 ? Math.random() * 5 : 0
  };
}

function baseRgb(hue: BinaryStream["hue"]): [number, number, number] {
  if (hue === "violet") return [168, 118, 232];
  if (hue === "cyan") return [96, 206, 218];
  return [130, 154, 184];
}

function headRgb(hue: BinaryStream["hue"]): [number, number, number] {
  if (hue === "cyan") return [214, 248, 255];
  if (hue === "violet") return [242, 224, 255];
  return [220, 232, 246];
}

/**
 * Palette-matched Matrix-style 0/1 binary rain ambient backdrop for the middle sections
 * of the cyber-creator-v1 template. Runs in a single viewport-sized sticky canvas,
 * pauses offscreen/hidden and keeps a still frame for touch, reduced motion and exports.
 */
export function CyberMatrixBackdrop({ staticDecorations = false }: { staticDecorations?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      return;
    }
    if (!ctx) return;

    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const coarsePointer = window.matchMedia?.("(pointer: coarse)");
    const pane = host.closest<HTMLElement>("[data-showcase-scroll]");
    const scrollTarget: EventTarget = pane ?? window;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let streams: BinaryStream[] = [];
    let frame = 0;
    let lastTime = 0;
    const canObserve = typeof IntersectionObserver === "function";
    let visible = !canObserve;
    let scrollBoost = 0;
    let lastScroll = pane?.scrollTop ?? window.scrollY ?? 0;
    let scrollParallax = 0;
    const pointer = { x: -9999, y: -9999, active: false };

    const rebuildStreams = (w: number, h: number) => {
      const spacing = w < 640 ? 28 : w < 1100 ? 30 : 32;
      const count = Math.max(10, Math.ceil(w / spacing));
      streams = Array.from({ length: count }, (_, idx) => {
        const jitter = ((idx * 17) % 7) - 3;
        return makeStream(idx * spacing + 12 + jitter, h, true);
      });
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const nextW = Math.round(rect.width);
      const nextH = Math.round(rect.height);
      const nextDpr = Math.min(1.5, window.devicePixelRatio || 1);
      if (nextW === width && nextH === height && nextDpr === dpr) return false;
      width = nextW;
      height = nextH;
      dpr = nextDpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      if (width && height) rebuildStreams(width, height);
      return true;
    };

    const render = (dt: number, animate: boolean) => {
      if (!ctx || !width || !height) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const radius = 155;
      const radiusSq = radius * radius;
      const rawParallax = (scrollParallax * 0.14) % height;
      const parallaxShift = (rawParallax + height) % height;

      for (const stream of streams) {
        if (animate) {
          if (!stream.active) {
            stream.cooldown -= dt;
            if (stream.cooldown <= 0) {
              Object.assign(stream, makeStream(stream.x, height, false));
            }
            continue;
          }
          const depthSpeedFactor = stream.depth === 0 ? 0.55 : stream.depth === 1 ? 0.9 : 1.25;
          stream.y += stream.speed * dt * (1 + scrollBoost * depthSpeedFactor);
          stream.mutateTimer -= dt;
          if (stream.mutateTimer <= 0) {
            const idx = Math.floor(Math.random() * stream.length);
            stream.glyphs[idx] = randomBit();
            stream.mutateTimer = 0.08 + Math.random() * 0.24;
          }
          if (stream.y - stream.length * stream.cellHeight > height + 24) {
            if (Math.random() < 0.3) {
              stream.active = false;
              stream.cooldown = 0.8 + Math.random() * 3.8;
            } else {
              Object.assign(stream, makeStream(stream.x, height, false));
            }
            continue;
          }
        } else if (!stream.active) {
          continue;
        }

        const cfg = DEPTH_CONFIG[stream.depth];
        ctx.font = `${stream.depth === 2 ? 600 : 400} ${cfg.fontSize}px ${FONT_STACK}`;
        // Emphasize outer columns slightly so center reading area stays airy and legible.
        const normX = Math.abs(stream.x / width - 0.5) * 2;
        const edgeGain = 0.58 + 0.58 * Math.pow(normX, 1.35);
        const rgb = baseRgb(stream.hue);
        const hRgb = headRgb(stream.hue);
        const yOffset = stream.depth === 0 ? parallaxShift * 0.45 : stream.depth === 1 ? parallaxShift : 0;

        for (let i = 0; i < stream.length; i++) {
          let gy = stream.y - i * stream.cellHeight + yOffset;
          if (gy > height + stream.cellHeight) gy -= height + stream.length * stream.cellHeight;
          if (gy < -stream.cellHeight || gy > height + stream.cellHeight) continue;

          const tailFade = Math.pow(1 - i / stream.length, 1.55);
          let prox = 0;
          if (pointer.active) {
            const dx = stream.x - pointer.x;
            const dy = gy - pointer.y;
            const distSq = dx * dx + dy * dy;
            if (distSq < radiusSq) {
              prox = Math.pow(1 - Math.sqrt(distSq) / radius, 1.6);
            }
          }

          if (i === 0) {
            const a = Math.min(0.92, (cfg.alpha * 1.65 * edgeGain) + prox * 0.45);
            ctx.fillStyle = `rgba(${hRgb[0]}, ${hRgb[1]}, ${hRgb[2]}, ${a.toFixed(3)})`;
            if (stream.depth >= 1 || prox > 0.2) {
              ctx.shadowColor = stream.hue === "cyan" ? "rgba(104, 224, 236, 0.55)" : "rgba(216, 174, 255, 0.5)";
              ctx.shadowBlur = prox > 0.2 ? 10 : 7;
            }
            ctx.fillText(stream.glyphs[i], stream.x, gy);
            ctx.shadowBlur = 0;
          } else {
            const r = Math.round(rgb[0] + (hRgb[0] - rgb[0]) * prox * 0.72);
            const g = Math.round(rgb[1] + (hRgb[1] - rgb[1]) * prox * 0.72);
            const b = Math.round(rgb[2] + (hRgb[2] - rgb[2]) * prox * 0.72);
            const a = Math.min(0.85, cfg.alpha * tailFade * edgeGain + prox * 0.34);
            if (a < 0.025) continue;
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
            ctx.fillText(stream.glyphs[i], stream.x, gy);
          }
        }
      }

      if (animate && scrollBoost > 0.005) {
        scrollBoost *= Math.pow(0.08, dt);
      } else {
        scrollBoost = 0;
      }
    };

    const tick = (now: number) => {
      if (!lastTime) lastTime = now;
      const elapsed = now - lastTime;
      if (elapsed >= 32) {
        const dt = Math.min(elapsed / 1000, 0.064);
        lastTime = now;
        render(dt, true);
      }
      frame = window.requestAnimationFrame(tick);
    };

    const update = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      if (!visible || document.hidden) return;
      const resized = resize();
      if (!width || !height) return;
      const still = staticDecorations || !!motion?.matches || !!coarsePointer?.matches
        || navigator.maxTouchPoints > 0 || !canObserve;
      if (resized || !canvas.dataset.ready || (still && pointer.active)) {
        pointer.active = false;
        render(0, false);
        canvas.dataset.ready = "true";
      }
      if (still) return;
      lastScroll = pane?.scrollTop ?? window.scrollY ?? 0;
      lastTime = performance.now();
      frame = window.requestAnimationFrame(tick);
    };

    const onScroll = () => {
      if (!frame) return;
      const next = pane?.scrollTop ?? window.scrollY ?? 0;
      const delta = next - lastScroll;
      lastScroll = next;
      scrollParallax -= delta * 0.6;
      const burst = Math.min(2.6, Math.abs(delta) * 0.028);
      if (burst > scrollBoost) scrollBoost = burst;
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!frame || event.pointerType !== "mouse") return;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (x >= -60 && x <= rect.width + 60 && y >= -60 && y <= rect.height + 60) {
        pointer.x = x;
        pointer.y = y;
        pointer.active = true;
      } else {
        pointer.active = false;
      }
    };

    const onPointerLeave = () => {
      pointer.active = false;
    };

    const intersection = canObserve
      ? new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        update();
      })
      : null;
    intersection?.observe(host);

    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    resizeObserver?.observe(canvas);

    window.addEventListener("resize", update);
    scrollTarget.addEventListener("scroll", onScroll, { passive: true });
    motion?.addEventListener?.("change", update);
    coarsePointer?.addEventListener?.("change", update);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave);

    update();

    return () => {
      window.cancelAnimationFrame(frame);
      intersection?.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("resize", update);
      scrollTarget.removeEventListener("scroll", onScroll);
      motion?.removeEventListener?.("change", update);
      coarsePointer?.removeEventListener?.("change", update);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
      delete canvas.dataset.ready;
    };
  }, [staticDecorations]);

  return (
    <div ref={hostRef} className="cyber-matrix-backdrop" aria-hidden="true">
      <div className="cyber-matrix-sticky">
        <div className="cyber-matrix-aurora" />
        <canvas ref={canvasRef} className="cyber-matrix-canvas" />
        <div className="cyber-matrix-grid" />
        <div className="cyber-matrix-vignette" />
      </div>
    </div>
  );
}
