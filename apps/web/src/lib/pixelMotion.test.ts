import { describe, expect, it } from "vitest";
import { brainRevealProgress, clamp, countFrames, magnetOffset, parallaxDepth, quantize, recordNearestToLine } from "./pixelMotion";

describe("像素动效纯函数", () => {
  it('keeps the nearest record highlighted across gaps instead of returning to the first visible card',()=>{
    const records=[{id:'first',top:0,bottom:200},{id:'second',top:220,bottom:400},{id:'third',top:420,bottom:600}];
    expect(recordNearestToLine(records,390)).toBe('second');
    expect(recordNearestToLine(records,408)).toBe('second');
    expect(recordNearestToLine(records,416)).toBe('third');
    expect(recordNearestToLine(records,450)).toBe('third');
    expect(recordNearestToLine([],450)).toBeUndefined();
  });
  it('opens the brain while a full-screen stage stays pinned, in bounded pixel steps',()=>{
    expect(brainRevealProgress(100,1800,1000)).toBe(0);
    expect(brainRevealProgress(0,1800,1000)).toBe(0);
    expect(brainRevealProgress(-400,1800,1000)).toBe(.5);
    expect(brainRevealProgress(-800,1800,1000)).toBe(1);
    expect(brainRevealProgress(-1200,1800,1000)).toBe(1);
    expect(brainRevealProgress(-288,1296,720)).toBe(.5);
    expect(brainRevealProgress(0,0,0)).toBe(0);
    expect(brainRevealProgress(Number.NaN,1800,1000)).toBe(0);
    expect(Number.isInteger(brainRevealProgress(-327,1800,1000)*16)).toBe(true);
  });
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
