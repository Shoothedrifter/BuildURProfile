const TOP = 76;
const REVEAL = 18;
const MIN_STACK_WIDTH = 600;
const MIN_VIEWPORT_WIDTH = 761;
const APPROACH_DISTANCE = 200;

export function observeCyberProjectStack(stack: HTMLElement): () => void {
  const cards = Array.from(stack.querySelectorAll<HTMLElement>(":scope > .cyber-project-card"));
  if (cards.length < 2) return () => {};

  const pane = stack.closest<HTMLElement>("[data-showcase-scroll]");
  const section = stack.closest("section");
  const scrollTarget = pane ?? window;
  const offsets = cards.map((_, index) => Math.min(index, 4) * REVEAL);
  let stacked = false;
  let zoom = 1;
  let scrollFrame = 0;
  let focusFrame = 0;

  const updateDepth = () => {
    scrollFrame = 0;
    if (!stacked) return;
    const bounds = stack.getBoundingClientRect();
    const viewport = pane?.getBoundingClientRect();
    if (bounds.bottom < (viewport?.top ?? 0) || bounds.top > (viewport?.bottom ?? window.innerHeight)) return;

    const positions = cards.map(card => card.getBoundingClientRect().top);
    cards.slice(0, -1).forEach((card, index) => {
      const reveal = offsets[index + 1] - offsets[index];
      const gap = (positions[index + 1] - positions[index]) / zoom - reveal;
      const progress = 1 - Math.max(0, Math.min(1, gap / APPROACH_DISTANCE));
      card.style.setProperty("--cyber-card-scale", String(1 - 0.03 * progress));
    });
  };
  const scheduleDepth = () => {
    if (stacked && !scrollFrame) scrollFrame = window.requestAnimationFrame(updateDepth);
  };
  const updateLayout = () => {
    const heights = cards.map(card => card.offsetHeight);
    zoom = stack.getBoundingClientRect().width / stack.offsetWidth || 1;
    const viewportHeight = (pane?.clientHeight ?? window.innerHeight) / zoom;
    const deckHeight = Math.max(...heights.map((height, index) => height + offsets[index]));
    stacked = window.innerWidth >= MIN_VIEWPORT_WIDTH
      && stack.clientWidth >= MIN_STACK_WIDTH
      && heights.every(height => height > 0) && deckHeight + TOP + 24 <= viewportHeight
      && !stack.querySelector("details[open], :focus-visible");
    stack.toggleAttribute("data-stacked", stacked);
    if (!stacked) {
      section?.style.removeProperty("--cyber-project-anchor");
      cards.forEach(card => card.style.removeProperty("--cyber-card-scale"));
      return;
    }

    // Center the overlapping cards in the visible canvas, leaving room for the sticky navigation.
    const inset = Math.max(TOP, (viewportHeight - deckHeight) / 2);
    stack.style.setProperty("--cyber-stack-inset", `${inset}px`);
    if (section) {
      // A jump to #projects should land before the second card starts covering the first.
      const headingHeight = (stack.getBoundingClientRect().top - section.getBoundingClientRect().top) / zoom;
      section.style.setProperty("--cyber-project-anchor", `${inset - headingHeight}px`);
    }
    // Keep the last card pinned briefly, even when it is shorter than the cards behind it.
    const hold = Math.max(140, Math.max(...heights) - heights[heights.length - 1] + 80);
    stack.style.setProperty("--cyber-stack-end-space", `${hold}px`);
    scheduleDepth();
  };
  const keepControlVisible = (control: HTMLElement | null) => {
    control?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  };
  const onToggle = (event: Event) => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement)) return;
    const wasStacked = stacked;
    updateLayout();
    if (wasStacked && details.open) keepControlVisible(details.querySelector("summary"));
  };
  const onFocusIn = (event: FocusEvent) => {
    if (!(event.target instanceof HTMLElement) || !event.target.matches(":focus-visible")) return;
    updateLayout();
    keepControlVisible(event.target);
  };
  const onFocusOut = () => {
    window.cancelAnimationFrame(focusFrame);
    focusFrame = window.requestAnimationFrame(updateLayout);
  };

  cards.forEach((card, index) => card.style.setProperty("--cyber-card-offset", `${offsets[index]}px`));
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(updateLayout) : null;
  observer?.observe(stack);
  if (pane) observer?.observe(pane);
  cards.forEach(card => observer?.observe(card));
  stack.addEventListener("toggle", onToggle, true);
  stack.addEventListener("focusin", onFocusIn);
  stack.addEventListener("focusout", onFocusOut);
  window.addEventListener("resize", updateLayout);
  scrollTarget.addEventListener("scroll", scheduleDepth, { passive: true });
  updateLayout();

  return () => {
    observer?.disconnect();
    stack.removeEventListener("toggle", onToggle, true);
    stack.removeEventListener("focusin", onFocusIn);
    stack.removeEventListener("focusout", onFocusOut);
    window.removeEventListener("resize", updateLayout);
    scrollTarget.removeEventListener("scroll", scheduleDepth);
    window.cancelAnimationFrame(scrollFrame);
    window.cancelAnimationFrame(focusFrame);
    stack.removeAttribute("data-stacked");
    section?.style.removeProperty("--cyber-project-anchor");
    stack.style.removeProperty("--cyber-stack-inset");
    stack.style.removeProperty("--cyber-stack-end-space");
    cards.forEach(card => {
      card.style.removeProperty("--cyber-card-scale");
      card.style.removeProperty("--cyber-card-offset");
    });
  };
}
