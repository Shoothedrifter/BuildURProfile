import { describe, expect, it } from "vitest";
import { clamp, countFrames, magnetOffset, parallaxDepth, quantize } from "./pixelMotion";

describe("像素动效纯函数", () => {
  it("quantize 取整到步进倍数，负数对称", () => {
    expect(quantize(7, 4)).toBe(8);
    expect(quantize(-3, 2)).toBe(-4);
    expect(quantize(0, 4)).toBe(0);
    expect(clamp(5, 0, 4)).toBe(4);
  });

  it("magnetOffset 以元素中心为零点、量化 2px、夹紧 ±4", () => {
    expect(magnetOffset(50, 0, 100, 0.12)).toBe(0);
    expect(magnetOffset(100, 0, 100, 0.12)).toBe(4);
    expect(magnetOffset(0, 0, 100, 0.12)).toBe(-4);
    // 负偶数 % 2 在 JS 中是 -0，用整除判断偶数
    for (const pointer of [0, 13, 27, 41, 66, 99]) expect(Number.isInteger(magnetOffset(pointer, 0, 100, 0.12) / 2)).toBe(true);
  });

  it("parallaxDepth 随首屏上移按 4px 步进增长，上限 32", () => {
    expect(parallaxDepth(0)).toBe(0);
    expect(parallaxDepth(10)).toBe(0);
    expect(parallaxDepth(-10)).toBe(4);
    expect(parallaxDepth(-70)).toBe(32);
  });

  it("countFrames 首帧 0、末帧终值、单调、长度 steps+1", () => {
    const frames = countFrames(60);
    expect(frames).toHaveLength(9);
    expect(frames[0]).toBe(0);
    expect(frames.at(-1)).toBe(60);
    expect([...frames].sort((a, b) => a - b)).toEqual(frames);
    const down = countFrames(-3);
    expect(down[0]).toBe(0);
    expect(down.at(-1)).toBe(-3);
    expect([...down].sort((a, b) => b - a)).toEqual(down);
    const decimal = countFrames(12.5);
    expect(decimal.at(-1)).toBe(12.5);
    expect(decimal.every(value => Number.isInteger(value * 10))).toBe(true);
  });
});
