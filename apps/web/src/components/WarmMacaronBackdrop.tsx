import { useLayoutEffect, useRef, type CSSProperties } from "react";

// 固定配方避免随机数引起 SSR 与客户端首帧不一致；负延迟让气泡一开始就分散在视口内。
const bubbles = [
  { size: 46, x: 2, y: 72, duration: 7, delay: -1.4 },
  { size: 28, x: 18, y: 34, duration: 6, delay: -3.8 },
  { size: 58, x: 10, y: 56, duration: 8, delay: -2.2 },
  { size: 22, x: 38, y: 18, duration: 5.5, delay: -4.3 },
  { size: 40, x: 28, y: 84, duration: 7.5, delay: -0.6 },
  { size: 66, x: 5, y: 42, duration: 9, delay: -5.1 },
  { size: 20, x: 48, y: 64, duration: 6.5, delay: -2.7 },
  { size: 34, x: 55, y: 26, duration: 7, delay: -5.7 },
  { size: 52, x: 14, y: 10, duration: 8.5, delay: -7.1 },
  { size: 72, x: 30, y: 90, duration: 6, delay: -0.3 },
  { size: 18, x: 60, y: 48, duration: 5.5, delay: -2.9 },
  { size: 38, x: 42, y: 6, duration: 7.5, delay: -6.6 },
] as const;

/** 受模板边界约束的共享背景，sticky 画布保持视口渐变连续，气泡不参与内容与焦点交互。 */
export function WarmMacaronBackdrop() {
  const scene = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = scene.current;
    const root = node?.closest<HTMLElement>(".warm-macaron");
    const scroller = root?.closest<HTMLElement>("[data-showcase-scroll]");
    if (!node || !root || !scroller) return;
    // CSS zoom 会缩小 vh；用实际画布高度补偿，避免 50% 预览底部露出纯色。
    const measure = () => {
      const scale = root.offsetWidth ? root.getBoundingClientRect().width / root.offsetWidth : 0;
      if (scale > 0 && scroller.clientHeight > 0) {
        node.style.setProperty("--macaron-scene-height", `${Math.ceil(scroller.clientHeight / scale) + 1}px`);
      }
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(scroller);
    observer?.observe(root);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  return <div className="macaron-backdrop" aria-hidden="true">
    <div ref={scene} className="macaron-backdrop-scene">
      {(["left", "right"] as const).map(side => <div key={side} className={`macaron-bubble-field macaron-bubble-field--${side}`}>
        {bubbles.map((bubble, index) => <i key={index} className="macaron-bubble" style={{
          "--bubble-size": `${bubble.size}px`,
          "--bubble-x": `${bubble.x}%`,
          "--bubble-y": `${side === "left" ? bubble.y : 100 - bubble.y}%`,
          "--bubble-duration": `${bubble.duration + (side === "right" ? 1 : 0)}s`,
          "--bubble-delay": `${bubble.delay - (side === "right" ? 1.8 : 0)}s`,
        } as CSSProperties} />)}
      </div>)}
    </div>
  </div>;
}
