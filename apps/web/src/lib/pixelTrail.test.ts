import { describe, expect, it } from "vitest";
import { pixelTrailBrushCells, pixelTrailCells, type PixelTrailPoint } from "./pixelTrail";

function expectContinuous(cells: PixelTrailPoint[]) {
  expect(new Set(cells.map(({ x, y }) => `${x},${y}`)).size).toBe(cells.length);
  cells.forEach(({ x, y }, index) => {
    expect(Number.isInteger(x / 24)).toBe(true);
    expect(Number.isInteger(y / 24)).toBe(true);
    if (index > 0) {
      const previous = cells[index - 1];
      expect(Math.abs(x - previous.x) + Math.abs(y - previous.y)).toBe(24);
    }
  });
}

describe("pixel trail grid", () => {
  it("snaps the first pointer to the containing 24px cell", () => {
    expect(pixelTrailCells(null, { x: 47, y: 71 })).toEqual([{ x: 24, y: 48 }]);
    expect(pixelTrailCells(null, { x: -1, y: -25 })).toEqual([{ x: -24, y: -48 }]);
  });

  it("returns a same-cell movement only once", () => {
    expect(pixelTrailCells({ x: 1, y: 2 }, { x: 23, y: 23 })).toEqual([{ x: 0, y: 0 }]);
  });

  it("fills every crossed cell during a fast horizontal movement", () => {
    const cells = pixelTrailCells({ x: 3, y: 10 }, { x: 245, y: 10 });
    expect(cells).toEqual([
      { x: 0, y: 0 }, { x: 24, y: 0 }, { x: 48, y: 0 },
      { x: 72, y: 0 }, { x: 96, y: 0 }, { x: 120, y: 0 },
      { x: 144, y: 0 }, { x: 168, y: 0 }, { x: 192, y: 0 },
      { x: 216, y: 0 }, { x: 240, y: 0 }
    ]);
    expectContinuous(cells);
  });

  it("walks vertical cells in reverse pointer order", () => {
    expect(pixelTrailCells({ x: 49, y: 145 }, { x: 49, y: 1 })).toEqual([
      { x: 48, y: 144 }, { x: 48, y: 120 }, { x: 48, y: 96 },
      { x: 48, y: 72 }, { x: 48, y: 48 }, { x: 48, y: 24 }, { x: 48, y: 0 }
    ]);
  });

  it.each([
    [{ x: 1, y: 2 }, { x: 74, y: 49 }],
    [{ x: 74, y: 49 }, { x: 1, y: 2 }],
    [{ x: -1, y: -1 }, { x: -74, y: -49 }]
  ])("connects a diagonal as a compact staircase from %j to %j", (from, to) => {
    const cells = pixelTrailCells(from, to);
    expect(cells).toHaveLength(6);
    expect(cells[0]).toEqual({ x: Math.floor(from.x / 24) * 24, y: Math.floor(from.y / 24) * 24 });
    expect(cells.at(-1)).toEqual({ x: Math.floor(to.x / 24) * 24, y: Math.floor(to.y / 24) * 24 });
    expectContinuous(cells);
    for (const cell of cells) {
      const start = cells[0];
      expect(Math.abs((cell.x - start.x) * 2 - (cell.y - start.y) * 3)).toBeLessThanOrEqual(48);
    }
  });

  it("caps a long movement at 64 connected cells while retaining its endpoint", () => {
    const cells = pixelTrailCells({ x: 0, y: 0 }, { x: 24000, y: 12000 });
    expect(cells).toHaveLength(64);
    expect(cells.at(-1)).toEqual({ x: 24000, y: 12000 });
    expectContinuous(cells);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("rejects non-finite coordinates: %s", value => {
    expect(pixelTrailCells(null, { x: value, y: 0 })).toEqual([]);
    expect(pixelTrailCells(null, { x: 0, y: value })).toEqual([]);
    expect(pixelTrailCells({ x: value, y: 0 }, { x: 0, y: 0 })).toEqual([]);
    expect(pixelTrailCells({ x: 0, y: value }, { x: 0, y: 0 })).toEqual([]);
  });
});

describe("pixel trail brush", () => {
  it("stamps the first pointer as a 2 by 2 brush on the 24px grid", () => {
    expect(pixelTrailBrushCells(null, { x: 47, y: 71 })).toEqual([
      { x: 24, y: 48 }, { x: 24, y: 72 },
      { x: 48, y: 48 }, { x: 48, y: 72 }
    ]);
    expect(pixelTrailBrushCells(null, { x: -1, y: -25 })).toEqual([
      { x: -24, y: -48 }, { x: -24, y: -24 },
      { x: 0, y: -48 }, { x: 0, y: -24 }
    ]);
  });

  it("keeps every horizontal cross-section exactly two cells high", () => {
    const cells = pixelTrailBrushCells({ x: 1, y: 2 }, { x: 74, y: 2 });
    const columns = [...new Set(cells.map(cell => cell.x))].sort((a, b) => a - b);
    expect(columns).toEqual([0, 24, 48, 72, 96]);
    for (const x of columns) {
      expect(cells.filter(cell => cell.x === x).map(cell => cell.y).sort((a, b) => a - b)).toEqual([0, 24]);
    }
  });

  it("keeps every vertical cross-section exactly two cells wide in reverse pointer order", () => {
    const cells = pixelTrailBrushCells({ x: 49, y: 145 }, { x: 49, y: 1 });
    const rows = [...new Set(cells.map(cell => cell.y))].sort((a, b) => a - b);
    expect(rows).toEqual([0, 24, 48, 72, 96, 120, 144, 168]);
    for (const y of rows) {
      expect(cells.filter(cell => cell.y === y).map(cell => cell.x).sort((a, b) => a - b)).toEqual([48, 72]);
    }
  });

  it("fills a continuous diagonal staircase without duplicate brush cells", () => {
    const cells = pixelTrailBrushCells({ x: 1, y: 2 }, { x: 74, y: 49 });
    expect(new Set(cells.map(({ x, y }) => `${x},${y}`)).size).toBe(cells.length);
    expect(cells.slice().sort((a, b) => a.y - b.y || a.x - b.x)).toEqual([
      { x: 0, y: 0 }, { x: 24, y: 0 }, { x: 48, y: 0 },
      { x: 0, y: 24 }, { x: 24, y: 24 }, { x: 48, y: 24 }, { x: 72, y: 24 },
      { x: 24, y: 48 }, { x: 48, y: 48 }, { x: 72, y: 48 }, { x: 96, y: 48 },
      { x: 48, y: 72 }, { x: 72, y: 72 }, { x: 96, y: 72 }
    ]);
  });

  it.each([
    { from: { x: 0, y: 0 }, to: { x: 24000, y: 0 }, minX: 22512, maxX: 24024, endpoint: [
      { x: 24000, y: 0 }, { x: 24000, y: 24 }, { x: 24024, y: 0 }, { x: 24024, y: 24 }
    ] },
    { from: { x: 24000, y: 0 }, to: { x: 0, y: 0 }, minX: 0, maxX: 1512, endpoint: [
      { x: 0, y: 0 }, { x: 0, y: 24 }, { x: 24, y: 0 }, { x: 24, y: 24 }
    ] }
  ])("retains 128 cells nearest the endpoint brush from $from.x to $to.x", ({ from, to, minX, maxX, endpoint }) => {
    const cells = pixelTrailBrushCells(from, to);
    expect(cells).toHaveLength(128);
    expect(new Set(cells.map(({ x, y }) => `${x},${y}`)).size).toBe(128);
    expect(cells).toEqual(expect.arrayContaining(endpoint));
    for (const { x, y } of cells) {
      expect(x).toBeGreaterThanOrEqual(minX);
      expect(x).toBeLessThanOrEqual(maxX);
      expect([0, 24]).toContain(y);
    }
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("rejects non-finite brush coordinates: %s", value => {
    expect(pixelTrailBrushCells(null, { x: value, y: 0 })).toEqual([]);
    expect(pixelTrailBrushCells(null, { x: 0, y: value })).toEqual([]);
    expect(pixelTrailBrushCells({ x: value, y: 0 }, { x: 0, y: 0 })).toEqual([]);
    expect(pixelTrailBrushCells({ x: 0, y: value }, { x: 0, y: 0 })).toEqual([]);
  });
});
