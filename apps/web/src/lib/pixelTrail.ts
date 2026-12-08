export type PixelTrailPoint = { x: number; y: number };

export const PIXEL_TRAIL_CELL = 24;

export function pixelTrailCells(from: PixelTrailPoint | null, to: PixelTrailPoint): PixelTrailPoint[] {
  if (!Number.isFinite(to.x) || !Number.isFinite(to.y)
    || (from && (!Number.isFinite(from.x) || !Number.isFinite(from.y)))) return [];

  let x = Math.floor(to.x / PIXEL_TRAIL_CELL);
  let y = Math.floor(to.y / PIXEL_TRAIL_CELL);
  const cells = [{ x: x * PIXEL_TRAIL_CELL, y: y * PIXEL_TRAIL_CELL }];
  if (!from) return cells;

  const startX = Math.floor(from.x / PIXEL_TRAIL_CELL);
  const startY = Math.floor(from.y / PIXEL_TRAIL_CELL);
  const dx = Math.abs(x - startX);
  const dy = Math.abs(y - startY);
  const distance = dx + dy;
  const directionX = Math.sign(x - startX);
  const directionY = Math.sign(y - startY);
  let horizontalSteps = 0;

  // Walk back from the endpoint so the capped tail stays connected.
  for (let step = 1; step <= Math.min(distance, 63); step++) {
    const nextHorizontalSteps = Math.round(step * (dx / distance));
    if (nextHorizontalSteps > horizontalSteps) x -= directionX;
    else y -= directionY;
    horizontalSteps = nextHorizontalSteps;
    cells.push({ x: x * PIXEL_TRAIL_CELL, y: y * PIXEL_TRAIL_CELL });
  }
  return cells.reverse();
}
