import { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeEngagement as Engagement } from "./HomeEngagement";

const endpoint = "https://waline.marshuni.fun/api/article";
const countsUrl = `${endpoint}?path=%2Fbuildurprofile%2F&type=time%2Creaction0`;
const reply = (data: unknown, errno = 0) => Response.json({ errno, data });
const reaction = () => screen.getByRole("button", { name: /^(点赞支持|取消点赞支持)，/ });
const write = (type: string, action: string) => expect.objectContaining({
  method: "POST",
  credentials: "omit",
  referrerPolicy: "origin",
  body: JSON.stringify({ path: "/buildurprofile/", type, action }),
});

let HomeEngagement: typeof Engagement;
const fetchMock = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  ({ HomeEngagement } = await import("./HomeEngagement"));
});

afterEach(() => vi.unstubAllGlobals());

describe("HomeEngagement", () => {
  it("counts the document once across Strict Mode, anchors and homepage remounts", async () => {
    fetchMock.mockResolvedValueOnce(reply([{ time: 11 }]))
      .mockImplementation(async () => reply([{ time: 11, reaction0: 2 }]));
    const homepage = render(<StrictMode><HomeEngagement /></StrictMode>);
    await screen.findByRole("button", { name: "点赞支持，2 个赞" });
    expect(screen.getByRole("group", { name: "浏览量：11" })).toBeInTheDocument();
    window.history.replaceState(null, "", "/#features");
    homepage.unmount();
    render(<HomeEngagement />);
    await screen.findByRole("button", { name: "点赞支持，2 个赞" });
    expect(fetchMock.mock.calls.filter(([, options]) => options.method === "POST")).toEqual([[endpoint, write("time", "inc")]]);
    expect(fetchMock).toHaveBeenCalledWith(countsUrl, expect.objectContaining({ cache: "no-store" }));
  });

  it.each(["/#share=token", "/upload"])("does not send statistics from %s", async route => {
    window.history.replaceState(null, "", route);
    await act(async () => { render(<HomeEngagement />); });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waits for confirmation, prevents double clicks, restores a like on reload and cancels it", async () => {
    fetchMock.mockResolvedValueOnce(reply([{ time: 20 }]))
      .mockResolvedValueOnce(reply([{ time: 20, reaction0: 3 }]));
    const homepage = render(<HomeEngagement />);
    await screen.findByRole("button", { name: "点赞支持，3 个赞" });
    let confirm!: (value: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { confirm = resolve; }));
    fireEvent.click(reaction());
    fireEvent.click(reaction());
    expect(reaction()).toBeDisabled();
    expect(reaction()).toHaveAttribute("aria-pressed", "false");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenLastCalledWith(endpoint, write("reaction0", "inc"));
    await act(async () => { confirm(reply([{ reaction0: 4 }])); });
    expect(reaction()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("group", { name: "浏览量：20" })).toBeInTheDocument();
    homepage.unmount();
    vi.resetModules();
    ({ HomeEngagement } = await import("./HomeEngagement"));
    fetchMock.mockResolvedValueOnce(reply([{ time: 21 }]))
      .mockResolvedValueOnce(reply([{ time: 21, reaction0: 4 }]));
    render(<HomeEngagement />);
    expect(await screen.findByRole("button", { name: "取消点赞支持，4 个赞" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("group", { name: "浏览量：21" })).toBeInTheDocument();
    fetchMock.mockResolvedValueOnce(reply([{ reaction0: 3 }]));
    fireEvent.click(reaction());
    expect(await screen.findByRole("button", { name: "点赞支持，3 个赞" })).toHaveAttribute("aria-pressed", "false");
    expect(fetchMock).toHaveBeenLastCalledWith(endpoint, write("reaction0", "desc"));
    expect(localStorage.getItem("buildurprofile:home-liked")).toBeNull();
  });

  it("reads counts after a failed visit write and leaves the previous state on reaction failure", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(reply([{ time: 7, reaction0: 0 }]))
      .mockResolvedValueOnce(reply(null, 403));
    render(<HomeEngagement />);
    fireEvent.click(await screen.findByRole("button", { name: "点赞支持，0 个赞" }));
    expect(await screen.findByText("点赞未确认，请稍后重试。")).toBeInTheDocument();
    expect(reaction()).toHaveAttribute("aria-pressed", "false");
    expect(reaction()).toHaveAccessibleName("点赞支持，0 个赞");
    expect(screen.getByRole("group", { name: "浏览量：7" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("shows unavailable placeholders instead of zero when both requests fail", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 403 }));
    await act(async () => { render(<HomeEngagement />); });
    expect(screen.getByRole("group", { name: "浏览量：暂不可用" })).toHaveTextContent("访问量暂不可用");
    expect(reaction()).toHaveTextContent("—");
    expect(reaction()).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

it("gives the footer reaction an explicit support label and reflects the confirmed state", async () => {
  fetchMock.mockResolvedValueOnce(reply([{ time: 12 }]))
    .mockResolvedValueOnce(reply([{ time: 12, reaction0: 3 }]))
    .mockResolvedValueOnce(reply([{ reaction0: 4 }]));
  render(<HomeEngagement />);
  expect(screen.getByRole("heading", { name: "喜欢这个创作方式？" })).toBeInTheDocument();
  expect(await screen.findByText("12 次访问")).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "点赞支持，3 个赞" }));
  expect(await screen.findByRole("button", { name: "取消点赞支持，4 个赞" })).toHaveTextContent("已点赞");
});
