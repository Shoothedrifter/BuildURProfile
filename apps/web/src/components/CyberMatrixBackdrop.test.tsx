import { StrictMode } from "react";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CyberMatrixBackdrop } from "./CyberMatrixBackdrop";

function setupCanvas() {
  const clearRect = vi.fn();
  const request = vi.fn<Window["requestAnimationFrame"]>().mockReturnValue(9);
  const cancel = vi.fn();
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    setTransform: vi.fn(), clearRect, fillText: vi.fn()
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 720));

  let observe: (visible: boolean) => void;
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      observe = visible => callback([{ isIntersecting: visible }]);
    }
    observe() {}
    disconnect = disconnect;
  });
  const coarse = Object.assign(new EventTarget(), { matches: false });
  const reduced = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) => query.includes("coarse") ? coarse : reduced);
  return { clearRect, request, cancel, coarse, reduced, disconnect, visible: (value: boolean) => observe(value) };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("赛博正文代码雨", () => {
  it.each(["导出", "触屏指针", "减少动态效果"])("%s 时首次可见绘制静帧，滚动不重绘", mode => {
    const canvas = setupCanvas();
    canvas.coarse.matches = mode === "触屏指针";
    canvas.reduced.matches = mode === "减少动态效果";
    const { container } = render(<StrictMode><CyberMatrixBackdrop staticDecorations={mode === "导出"} /></StrictMode>);
    canvas.visible(true);
    expect(container.querySelector("canvas")).toHaveAttribute("data-ready", "true");
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(canvas.clearRect).toHaveBeenCalledTimes(1);
    expect(canvas.request).not.toHaveBeenCalled();
  });

  it("桌面仅在正文可见时持续绘制，并响应系统偏好变化与卸载", () => {
    const canvas = setupCanvas();
    const { unmount } = render(<StrictMode><CyberMatrixBackdrop /></StrictMode>);
    expect(canvas.request).not.toHaveBeenCalled();
    canvas.visible(true);
    expect(canvas.request).toHaveBeenCalledTimes(1);
    canvas.request.mock.calls[0][0](performance.now() + 50);
    expect(canvas.clearRect).toHaveBeenCalledTimes(2);
    canvas.visible(false);
    expect(canvas.cancel).toHaveBeenLastCalledWith(9);
    canvas.reduced.matches = true;
    canvas.reduced.dispatchEvent(new Event("change"));
    canvas.visible(true);
    expect(canvas.request).toHaveBeenCalledTimes(2);
    canvas.reduced.matches = false;
    canvas.reduced.dispatchEvent(new Event("change"));
    expect(canvas.request).toHaveBeenCalledTimes(3);
    unmount();
    expect(canvas.cancel).toHaveBeenLastCalledWith(9);
    expect(canvas.disconnect).toHaveBeenCalled();
    canvas.reduced.dispatchEvent(new Event("change"));
    expect(canvas.request).toHaveBeenCalledTimes(3);
  });
});
