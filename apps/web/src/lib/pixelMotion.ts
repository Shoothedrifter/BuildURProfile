// 像素动效的纯函数层：所有连续量都量化到固定步进（2px / 4px），
// 再交给 CSS 的 steps() 曲线播放，避免平滑缓动破坏像素语汇。

/** 把任意数值取整到 step 的整数倍；.5 向远离零取整，保证正负对称（Math.round 会偏向 +∞）。 */
export const quantize = (value: number, step: number): number => {
  const turns = value / step;
  return Math.sign(turns) * Math.round(Math.abs(turns)) * step;
};

/** 夹紧到 [min, max]。 */
export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Full-screen opener: split in sixteen steps over the pinned scroll distance. */
export function brainRevealProgress(top: number, height: number, viewportHeight: number): number {
  if (![top, height, viewportHeight].every(Number.isFinite) || height <= viewportHeight || viewportHeight <= 0) return 0;
  return clamp(quantize(-top / (height - viewportHeight), 1 / 16), 0, 1);
}

/** Keep the closest record active even while the reading line crosses the gap between cards. */
export function recordNearestToLine(records: readonly {id:string;top:number;bottom:number}[], line:number): string | undefined {
  let closest:string|undefined;
  let distance=Infinity;
  for(const record of records){
    const next=Math.max(record.top-line,line-record.bottom,0);
    if(next<distance){closest=record.id;distance=next;}
  }
  return closest;
}

/**
 * 磁吸偏移：以元素中心为零点，按 ratio 放大指针距离后量化到 2px，夹紧 ±4px。
 * pointer 为指针在轴上的坐标，start / length 为元素在该轴的起点与长度。
 */
export const magnetOffset = (pointer: number, start: number, length: number, ratio: number): number =>
  clamp(quantize((pointer - start - length / 2) * ratio, 2), -4, 4);

/**
 * 首屏视差深度：首屏向上滚出时地台按 4px 步进下沉，最多 32px；首屏未上移或已滚出时为 0。
 * heroTop 为首屏元素的 getBoundingClientRect().top。
 */
export const parallaxDepth = (heroTop: number): number => clamp(quantize(-heroTop * 0.5, 4), 0, 32);

/**
 * 数字滚动的帧序列：首帧 0、末帧 final，中间按 ease-out cubic 采样 steps 帧，
 * 并按 final 的小数位数取整，保证每帧都是可以直接写进 DOM 的数值。
 */
export const countFrames = (final: number, steps = 8): number[] => {
  const decimals = String(final).split(".")[1]?.length ?? 0;
  const frames = Array.from({ length: steps }, (_, index) => {
    const progress = 1 - (1 - index / steps) ** 3;
    return Number((final * progress).toFixed(decimals));
  });
  frames.push(final);
  return frames;
};
