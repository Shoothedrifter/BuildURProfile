import type { PointerEvent } from "react";

/**
 * Lightweight mouse-only holographic spotlight & gentle 3D tilt via CSS custom properties.
 * Avoids React re-renders on pointermove and automatically resets on pointer leave.
 */
export function cyberCardPointerMove(event: PointerEvent<HTMLElement>, enabled: boolean, maxTilt = 3.2) {
  if (!enabled || event.pointerType !== "mouse") return;
  const node = event.currentTarget;
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const px = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  const py = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  node.style.setProperty("--spot-x", `${(px * 100).toFixed(2)}%`);
  node.style.setProperty("--spot-y", `${(py * 100).toFixed(2)}%`);
  node.style.setProperty("--spot-opacity", "1");
  node.style.setProperty("--tilt-x", `${((px - 0.5) * 2 * maxTilt).toFixed(2)}deg`);
  node.style.setProperty("--tilt-y", `${((0.5 - py) * 2 * maxTilt * 0.72).toFixed(2)}deg`);
}

export function cyberCardPointerLeave(event: PointerEvent<HTMLElement>) {
  const node = event.currentTarget;
  node.style.setProperty("--spot-opacity", "0");
  node.style.removeProperty("--tilt-x");
  node.style.removeProperty("--tilt-y");
}
