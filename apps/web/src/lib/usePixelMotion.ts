import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { countFrames, magnetOffset, parallaxDepth } from "./pixelMotion";

export type PixelMotionPreference = { reduced: boolean; fine: boolean };

const initialPreference: PixelMotionPreference = { reduced: false, fine: false };

const readPreference = (): PixelMotionPreference => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return initialPreference;
  return {
    reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    fine: window.matchMedia("(hover: hover) and (pointer: fine)").matches,
  };
};

/**
 * 统一的动效偏好：减弱动态（reduced）与鼠标环境（fine）。
 * 客户端首次渲染即读取 matchMedia（惰性初始化；hook state 不进 DOM，不会造成 hydration 不一致），
 * SSR 与无 matchMedia 的环境为两者皆否；之后跟随系统设置变化（change 事件）更新。
 */
export function usePixelMotionPreference(): PixelMotionPreference {
  const [preference, setPreference] = useState<PixelMotionPreference>(readPreference);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fineQuery = window.matchMedia("(hover: hover) and (pointer: fine)");
    const read = () => setPreference({ reduced: reducedQuery.matches, fine: fineQuery.matches });
    reducedQuery.addEventListener("change", read);
    fineQuery.addEventListener("change", read);
    return () => {
      reducedQuery.removeEventListener("change", read);
      fineQuery.removeEventListener("change", read);
    };
  }, []);
  return preference;
}

/**
 * 磁吸：鼠标在元素上移动时，把指针相对元素中心的偏移按比例量化后写成 --pixel-x / --pixel-y，
 * 由 CSS 以 steps 过渡跟随。忽略触控指针；离开或禁用时清掉变量复位。
 * signal 只作重新订阅的依赖：元素可能因 config 变化重新挂载，ref 对象不变但 current 换了节点。
 */
export function usePixelMagnet(ref: RefObject<HTMLElement | null>, enabled: boolean, signal?: unknown): void {
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const rect = element.getBoundingClientRect();
      element.style.setProperty("--pixel-x", `${magnetOffset(event.clientX, rect.left, rect.width, 0.12)}px`);
      element.style.setProperty("--pixel-y", `${magnetOffset(event.clientY, rect.top, rect.height, 0.16)}px`);
    };
    const reset = () => {
      element.style.removeProperty("--pixel-x");
      element.style.removeProperty("--pixel-y");
    };
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerleave", reset);
    return () => {
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerleave", reset);
      reset();
    };
  }, [ref, enabled, signal]);
}

/**
 * 首屏视差：滚动时把首屏的 top 换算成 4px 步进的 --pixel-depth（见 parallaxDepth），
 * 首屏滚出视口后移除变量让地台复位。scroll 用 capture 以覆盖编辑预览的容器内滚动，
 * 与章节高亮同一监听方式；rAF 节流，resize 同样重算。
 */
export function usePixelParallax(ref: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const rect = element.getBoundingClientRect();
      const visible = rect.bottom > 0 && rect.top < window.innerHeight;
      if (visible) element.style.setProperty("--pixel-depth", `${parallaxDepth(rect.top)}px`);
      else element.style.removeProperty("--pixel-depth");
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(update); };
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    update();
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      element.style.removeProperty("--pixel-depth");
    };
  }, [ref, enabled]);
}

/**
 * 点击涟漪：返回挂在容器上的 pointerdown 处理器，对按下位置最近的带 data-pixel-ripple 控件
 * 插入一个 12px 方框（.pixel-ripple），480ms 后移除。只响应主键；触屏同样播放（与设计稿一致）；
 * 减弱动态（enabled 为 false）时不生成。卸载时清掉全部待移除的方框与定时器。
 */
export function usePixelRipple(enabled: boolean): (event: ReactPointerEvent<HTMLElement>) => void {
  const pending = useRef(new Map<number, HTMLSpanElement>());
  useEffect(() => {
    const timers = pending.current;
    return () => {
      for (const [timer, ripple] of timers) {
        window.clearTimeout(timer);
        ripple.remove();
      }
      timers.clear();
    };
  }, []);
  return event => {
    if (!enabled || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-pixel-ripple]") : null;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const ripple = document.createElement("span");
    ripple.className = "pixel-ripple";
    ripple.setAttribute("aria-hidden", "true");
    ripple.style.left = `${event.clientX - rect.left - 6}px`;
    ripple.style.top = `${event.clientY - rect.top - 6}px`;
    target.appendChild(ripple);
    const timer = window.setTimeout(() => {
      ripple.remove();
      pending.current.delete(timer);
    }, 480);
    pending.current.set(timer, ripple);
  };
}

/**
 * 数字滚动：观察容器内全部 .pixel-data，首次进入视口后给卡片打 data-playing（触发条形生长动画），
 * 并把每个 dd[data-count] 的文本从 0 按 countFrames 逐帧写到终值（约 850ms，与条形动画同步）；每张卡片只播一次。
 * aria-label 始终是终值，屏幕阅读器不受滚动影响。signal 只作重新订阅的依赖：调用方传成果内容签名
 * （而非 config 派生对象的引用），这样编辑预览里与成果无关的改动不会让可见卡片重播。
 * 无 IntersectionObserver 或 enabled 为 false 时什么都不做，数字直接显示终值。
 */
export function usePixelCountUp(ref: RefObject<HTMLElement | null>, enabled: boolean, signal: unknown): void {
  useEffect(() => {
    const root = ref.current;
    if (!enabled || !root || typeof IntersectionObserver === "undefined") return;
    const timers = new Set<number>();
    const play = (card: HTMLElement) => {
      if (card.hasAttribute("data-playing")) return;
      card.setAttribute("data-playing", "");
      for (const dd of card.querySelectorAll<HTMLElement>("dd[data-count]")) {
        const frames = countFrames(Number(dd.dataset.count));
        const unit = dd.dataset.unit ?? "";
        let index = 0;
        dd.textContent = `${frames[0]}${unit}`;
        const step = () => {
          index += 1;
          dd.textContent = `${frames[index]}${unit}`;
          if (index < frames.length - 1) {
            const timer = window.setTimeout(step, 106);
            timers.add(timer);
          }
        };
        const timer = window.setTimeout(step, 106);
        timers.add(timer);
      }
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const card = entry.target as HTMLElement;
        observer.unobserve(card);
        play(card);
      }
    }, { threshold: 0.18 });
    const cards = root.querySelectorAll<HTMLElement>(".pixel-data");
    for (const card of cards) observer.observe(card);
    return () => {
      observer.disconnect();
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
      // 文本节点被 textContent 整体替换后 React 不再持有它们：清理时把数字写回终值
      //（cleanup 在 commit 之后运行，此时 data-count 已是 React 写入的新值），避免卡在中间帧
      for (const dd of root.querySelectorAll<HTMLElement>("dd[data-count]")) dd.textContent = dd.dataset.count + (dd.dataset.unit ?? "");
      for (const card of cards) card.removeAttribute("data-playing");
    };
  }, [ref, enabled, signal]);
}
