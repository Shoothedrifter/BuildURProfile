import { useEffect, useState, type MouseEvent, type RefObject } from "react";

const screenIds = ["intro", "features", "design", "check", "tips"];
const animatedIntroQuery = "(min-width: 761px) and (min-height: 720px) and (prefers-reduced-motion: no-preference)";
const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** 统一文档滚动与屏内阅读进度；提示未出现时同时退出焦点序列。 */
export function useJourneyNavigation(root: RefObject<HTMLDivElement | null>) {
  const [active, setActive] = useState("");

  useEffect(() => {
    const home = root.current;
    if (!home) return;
    const screens = screenIds.map(id => home.querySelector<HTMLElement>(`#${id}`)).filter((node): node is HTMLElement => Boolean(node));
    const animated = window.matchMedia?.(animatedIntroQuery);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let mounted = true;
    const paint = () => {
      frame = 0;
      const intro = screens[0];
      if (intro) {
        const bounds = intro.getBoundingClientRect();
        const progress = clamp(-bounds.top / Math.max(1, bounds.height - window.innerHeight));
        intro.style.setProperty("--journey-progress", String(progress));
        intro.toggleAttribute("data-journey-done", progress >= .5);
      }
      for (const screen of screens) {
        const scroller = screen.querySelector<HTMLElement>("[data-journey-scroll]");
        const next = screen.querySelector<HTMLAnchorElement>("[data-journey-next]");
        if (!scroller || !next) continue;
        const end = screen.id === "intro" && animated?.matches
          ? -screen.getBoundingClientRect().top >= screen.getBoundingClientRect().height - window.innerHeight - 12
          : scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8;
        next.toggleAttribute("data-ready", end);
        next.setAttribute("aria-hidden", String(!end));
        next.tabIndex = end ? 0 : -1;
      }
      const visible = screens.filter(screen => screen.getBoundingClientRect().top <= window.innerHeight * .5).at(-1);
      setActive(visible?.id ?? "");
    };
    const requestPaint = () => { if (mounted && !frame) frame = window.requestAnimationFrame(paint); };
    const readAddress = () => {
      const id = window.location.hash.slice(1);
      if (!screenIds.includes(id)) return;
      const screen = screens.find(node => node.id === id);
      if (screen) window.scrollTo({ top: screen.getBoundingClientRect().top + window.scrollY, behavior: "instant" });
      requestPaint();
    };
    home.addEventListener("scroll", requestPaint, { capture: true, passive: true });
    window.addEventListener("scroll", requestPaint, { passive: true });
    window.addEventListener("resize", requestPaint);
    window.addEventListener("hashchange", readAddress);
    window.addEventListener("popstate", readAddress);
    animated?.addEventListener?.("change", requestPaint);
    reduced?.addEventListener?.("change", requestPaint);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(requestPaint);
    home.querySelectorAll<HTMLElement>("[data-journey-scroll], [data-journey-scroll] > *").forEach(node => observer?.observe(node));
    void document.fonts?.ready.then(requestPaint);
    requestPaint();
    readAddress();
    return () => {
      mounted = false;
      home.removeEventListener("scroll", requestPaint, true);
      window.removeEventListener("scroll", requestPaint);
      window.removeEventListener("resize", requestPaint);
      window.removeEventListener("hashchange", readAddress);
      window.removeEventListener("popstate", readAddress);
      animated?.removeEventListener?.("change", requestPaint);
      reduced?.removeEventListener?.("change", requestPaint);
      observer?.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [root]);

  function navigate(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
    const id = anchor?.getAttribute("href")?.slice(1);
    if (!id || !screenIds.includes(id)) return;
    const screen = root.current?.querySelector<HTMLElement>(`#${id}`);
    if (!screen) return;
    event.preventDefault();
    screen.querySelector<HTMLElement>("[data-journey-scroll]")?.scrollTo?.({ top: 0, behavior: "instant" });
    // 返回首屏时标题仍处于动画隐藏阶段，聚焦稳定的分幕容器。
    const focusTarget = id === "intro" ? screen : screen.querySelector<HTMLElement>("h1, h2");
    focusTarget?.focus({ preventScroll: true });
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: screen.getBoundingClientRect().top + window.scrollY, behavior: reduce ? "instant" : "smooth" });
    window.history.replaceState(window.history.state, "", `#${id}`);
    setActive(id);
  }

  return { active, navigate };
}
