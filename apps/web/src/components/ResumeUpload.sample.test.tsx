import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResumeUpload } from "./ResumeUpload";
import { preflightPdf } from "../lib/pdfPreflight";
import { resumeApi } from "../lib/resumeApi";

vi.mock("../lib/resumeApi", () => ({ resumeApi: {
  upload: vi.fn(), parse: vi.fn(), status: vi.fn(), cancel: vi.fn()
} }));
vi.mock("../lib/pdfPreflight", () => ({ preflightPdf: vi.fn() }));

const pdfBytes = new TextEncoder().encode("%PDF-1.7\nsynthetic example\n%%EOF");
const sampleResponse = (bytes = pdfBytes): Response => ({
  ok: true, arrayBuffer: async () => bytes.slice().buffer
}) as Response;
const fetchSample = vi.fn<typeof fetch>();
const renderUpload = () => render(<StrictMode><ResumeUpload /></StrictMode>);
const selectSample = () => fireEvent.click(screen.getByRole("button", { name: "使用示例简历" }));

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  fetchSample.mockReset();
  fetchSample.mockResolvedValue(sampleResponse());
  vi.stubGlobal("fetch", fetchSample);
  vi.mocked(preflightPdf).mockReset().mockResolvedValue({ pageCount: 1 });
  vi.mocked(resumeApi.cancel).mockResolvedValue({ status: "CANCELLED" });
  vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "sample-file", pageCount: 1 });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "sample-resume", status: "QUEUED" });
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "sample-resume", status: "RUNNING", stage: "extract_layout" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("在右栏上传须知下方提供示例入口，没有推荐标识，预览与选用共用同一份 PDF", () => {
  renderUpload();
  const entry = screen.getByRole("region", { name: "示例简历" });
  const notice = within(screen.getByRole("complementary")).getByRole("region", { name: "上传须知" });
  expect(notice.nextElementSibling).toBe(entry);
  expect(within(entry).getByRole("button")).toHaveClass("proof-button--secondary");
  expect(screen.queryByText("推荐体验")).not.toBeInTheDocument();
  const preview = within(entry).getByRole("link", { name: /预览 PDF/ });
  expect(preview).toHaveAttribute("href", "/sample/resume-example.pdf");
  expect(preview).toHaveAttribute("target", "_blank");
  expect(preview).toHaveAttribute("rel", expect.stringContaining("noopener"));
  expect(fetchSample).not.toHaveBeenCalled();
  expect(screen.getByRole("region", { name: "上传须知" })).toHaveTextContent("保留 30 天");
});

it("选用示例后保留 PDF 字节并经现有预检，主动上传后才创建真实解析任务", async () => {
  renderUpload();
  selectSample();
  await screen.findByText(/✓ 页数 1/);
  expect(fetchSample).toHaveBeenCalledWith("/sample/resume-example.pdf", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  const file = vi.mocked(preflightPdf).mock.calls[0][0];
  expect(file).toBeInstanceOf(File);
  expect(file.name).toBe("示例简历.pdf");
  expect(file.type).toBe("application/pdf");
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
  expect(Array.from(new Uint8Array(bytes))).toEqual(Array.from(pdfBytes));
  expect(screen.queryByRole("region", { name: "示例简历" })).not.toBeInTheDocument();
  expect(resumeApi.upload).not.toHaveBeenCalled();
  expect(resumeApi.parse).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  await waitFor(() => expect(resumeApi.parse).toHaveBeenCalledWith("sample-file", false));
  expect(resumeApi.upload).toHaveBeenCalledWith(file, expect.any(Function));
  expect(screen.queryByRole("button", { name: "使用示例简历" })).not.toBeInTheDocument();
});

it("示例同样等待预检，移除后恢复体验入口", async () => {
  let finishCheck!: (result: { pageCount: number }) => void;
  vi.mocked(preflightPdf).mockReturnValue(new Promise(resolve => { finishCheck = resolve; }));
  renderUpload();
  selectSample();
  await screen.findByText("正在检查文件…");
  expect(screen.getByRole("button", { name: "上传并解析简历 →" })).toBeDisabled();
  await act(async () => finishCheck({ pageCount: 1 }));
  expect(screen.getByRole("button", { name: "上传并解析简历 →" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "移除文件" }));
  expect(screen.getByRole("button", { name: "使用示例简历" })).toBeEnabled();
  expect(screen.queryByText("示例简历.pdf")).not.toBeInTheDocument();
});

it.each(["HTTP 失败", "HTML 响应", "空文件", "网络失败"])("%s 时保留个人上传并允许重试示例", async reason => {
  if (reason === "HTTP 失败") fetchSample.mockResolvedValueOnce({ ok: false } as Response);
  if (reason === "HTML 响应") fetchSample.mockResolvedValueOnce(sampleResponse(new TextEncoder().encode("<html>not a PDF</html>")));
  if (reason === "空文件") fetchSample.mockResolvedValueOnce(sampleResponse(new Uint8Array()));
  if (reason === "网络失败") fetchSample.mockRejectedValueOnce(new Error("network failed"));
  renderUpload();
  selectSample();
  expect(await screen.findByRole("alert")).toHaveTextContent("示例简历暂时无法载入");
  expect(screen.getByLabelText("选择或拖入 PDF 简历")).toBeEnabled();
  expect(preflightPdf).not.toHaveBeenCalled();
  selectSample();
  await screen.findByText(/✓ 页数 1/);
  expect(fetchSample).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it.each(["成功", "失败"])("改选个人文件会取消下载，晚到的示例%s不会覆盖新选择", async outcome => {
  let resolveFetch!: (response: Response) => void;
  let rejectFetch!: (reason: Error) => void;
  fetchSample.mockReturnValue(new Promise((resolve, reject) => { resolveFetch = resolve; rejectFetch = reject; }));
  renderUpload();
  selectSample();
  const signal = fetchSample.mock.calls[0][1]?.signal;
  fireEvent.change(screen.getByLabelText("选择或拖入 PDF 简历"), {
    target: { files: [new File(["%PDF-synthetic"], "personal.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText(/✓ 页数 1/);
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    if (outcome === "成功") resolveFetch(sampleResponse());
    else rejectFetch(new Error("late error"));
  });
  expect(screen.getByText("personal.pdf")).toBeInTheDocument();
  expect(screen.queryByText("示例简历.pdf")).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(preflightPdf).toHaveBeenCalledTimes(1);
});

it("下载期间不重复请求，离开页面时取消下载", () => {
  fetchSample.mockReturnValue(new Promise(() => {}));
  const view = renderUpload();
  selectSample();
  const loading = screen.getByRole("button", { name: "正在载入示例…" });
  expect(loading).toBeDisabled();
  fireEvent.click(loading);
  expect(fetchSample).toHaveBeenCalledTimes(1);
  const signal = fetchSample.mock.calls[0][1]?.signal;
  view.unmount();
  expect(signal?.aborted).toBe(true);
});

it("下载超时后取消请求并恢复重试入口", async () => {
  vi.useFakeTimers();
  fetchSample.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
  renderUpload();
  selectSample();
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(screen.getByRole("alert")).toHaveTextContent("示例简历暂时无法载入");
  expect(screen.getByRole("button", { name: "使用示例简历" })).toBeEnabled();
});

it("首屏 HTML 不提前显示示例入口，恢复解析中任务时也不显示", async () => {
  expect(renderToString(<ResumeUpload />)).not.toContain("proof-sample-title");
  sessionStorage.setItem("burp-agent-resume-id", "previous-resume");
  renderUpload();
  await screen.findByText("提取文本…");
  expect(screen.queryByRole("region", { name: "示例简历" })).not.toBeInTheDocument();
});

it("从已完成的草稿返回后仍可选用示例，创建独立的新上传", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "previous-resume");
  sessionStorage.setItem("burp-agent-file-id", "previous-file");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "previous-resume", fileId: "previous-file", status: "SUCCEEDED" });
  renderUpload();
  await screen.findByRole("link", { name: /继续核对/ });
  selectSample();
  await screen.findByText(/✓ 页数 1/);
  expect(sessionStorage.getItem("burp-agent-file-id")).toBeNull();
  expect(screen.queryByRole("link", { name: /继续核对/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "上传并解析简历 →" })).toBeEnabled();
});
