import { beforeEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import UploadPage from "./page";
import { ResumeUpload } from "../../components/ResumeUpload";
import { resumeApi } from "../../lib/resumeApi";
import { preflightPdf } from "../../lib/pdfPreflight";

vi.mock("../../lib/resumeApi", () => ({ resumeApi: {
  upload: vi.fn(), parse: vi.fn(), status: vi.fn(), cancel: vi.fn()
} }));
// 预检依赖 pdf.js worker，jsdom 下整体 mock；默认当作 2 页可读 PDF
vi.mock("../../lib/pdfPreflight", () => ({ preflightPdf: vi.fn() }));

it("作为独立步骤页渲染上传流程，而不是重定向回首页锚点", () => {
  const view = render(<UploadPage />);
  // 顶部步骤条处于第 1 步「上传简历」
  expect(screen.getByRole("listitem", { current: "step" })).toHaveTextContent("上传简历");
  // ResumeUpload 的真实上传区挂载在本页
  expect(screen.getByText(/将 PDF 拖到这里/)).toBeInTheDocument();
  // 可返回首页
  expect(screen.getByRole("link", { name: "← 返回首页" })).toHaveAttribute("href", "/");
  view.unmount();
});

beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(resumeApi.upload).mockReset();
  vi.mocked(resumeApi.parse).mockReset();
  vi.mocked(resumeApi.status).mockReset();
  vi.mocked(resumeApi.cancel).mockReset();
  // 组件对 cancel 的返回值直接 .catch：reset 后不补默认返回，任何触发取消 / 回到空态的用例都会以 TypeError 失败
  vi.mocked(resumeApi.cancel).mockResolvedValue({ status: "CANCELLED" });
  vi.mocked(preflightPdf).mockReset();
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 2 });
  // jsdom 未实现导航；用 spy 捕获跳转调用
  const assign = vi.fn();
  Object.defineProperty(window, "location", {
    value: { ...window.location, assign }, writable: true
  });
  vi.stubGlobal("locationAssignSpy", assign);
});

it("从编辑器返回上传页时不因已完成的旧任务被强制跳回编辑器", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-done");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-done", status: "SUCCEEDED" });
  const view = render(<ResumeUpload />);
  // 已完成的旧任务只提供手动入口，不再自动导航
  expect(await screen.findByRole("link", { name: /打开编辑器/ })).toBeInTheDocument();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect((globalThis as Record<string, unknown>).locationAssignSpy).not.toHaveBeenCalled();
  view.unmount();
});

it("本次会话上传的简历解析成功后仍自动进入编辑器", async () => {
  vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "file-1", pageCount: 2 });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "SUCCEEDED" });
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText(/✓ 页数/);
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  await waitFor(() => expect((globalThis as Record<string, unknown>).locationAssignSpy)
    .toHaveBeenCalledWith("/editor/resume-1"));
  view.unmount();
});

it("keeps the retention notice before uploading, then queues Agent parse", async () => {
  vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "file-1", pageCount: 3 });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "classify_sections", progress: 45 });
  const view = render(<ResumeUpload />);
  expect(within(screen.getByRole("region", { name: "上传须知" })).getByText(/私有原件与草稿保留 30 天/)).toBeVisible();
  expect(screen.queryByText(/本机 OCR 只在你主动选择后处理无文字页/)).not.toBeInTheDocument();
  expect(screen.getByText("每次仅支持上传一份 PDF 简历。")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText(/✓ 页数/);
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  await waitFor(() => expect(resumeApi.parse).toHaveBeenCalledWith("file-1", false));
  // 解析阶段映射到四步列表的「识别简历模块和条目」，同时展示百分比进度
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("识别简历模块和条目"));
  expect(screen.getByRole("status")).toHaveTextContent("45%");
  expect(sessionStorage.getItem("burp-agent-resume-id")).toBe("resume-1");
  view.unmount();
});

it("can retry a failed Agent parse after refreshing the upload page", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-1");
  sessionStorage.setItem("burp-agent-file-id", "file-1");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "FAILED",
    errorCode: "PARSE_FAILED" });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  const view = render(<ResumeUpload />);
  expect(await screen.findByRole("alert")).toHaveTextContent("PARSE_FAILED");
  fireEvent.click(screen.getByRole("button", { name: "重新解析原 PDF" }));
  await waitFor(() => expect(resumeApi.parse).toHaveBeenCalledWith("file-1", false));
  view.unmount();
});

it("recovers a previous upload's file ID from the owned status response", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-1");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", fileId: "file-1",
    status: "FAILED", errorCode: "PARSE_FAILED" });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  const view = render(<ResumeUpload />);
  expect(await screen.findByRole("alert")).toHaveTextContent("PARSE_FAILED");
  expect(sessionStorage.getItem("burp-agent-file-id")).toBe("file-1");
  fireEvent.click(screen.getByRole("button", { name: "重新解析原 PDF" }));
  await waitFor(() => expect(resumeApi.parse).toHaveBeenCalledWith("file-1", false));
  view.unmount();
});

it("explains why an encrypted PDF is rejected", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-1");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "FAILED",
    errorCode: "PDF_ENCRYPTED" });
  const view = render(<ResumeUpload />);
  expect(await screen.findByRole("alert")).toHaveTextContent(/加密/);
  view.unmount();
});

it("retries an unreadable scanned PDF through the same parser", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-1");
  sessionStorage.setItem("burp-agent-file-id", "file-1");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "FAILED",
    fileId: "file-1", errorCode: "PDF_NO_TEXT", ocrAvailable: true });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  const view = render(<ResumeUpload />);
  expect(await screen.findByRole("alert")).toHaveTextContent(/没有可辨认的文字/);
  expect(screen.queryByRole("button", { name: /OCR/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /重新解析/ }));
  await waitFor(() => expect(resumeApi.parse).toHaveBeenCalledWith("file-1", false));
  view.unmount();
});

it("highlights the drop zone while a file is dragged over it and resets on drop", async () => {
  const view = render(<ResumeUpload />);
  const zone = screen.getByText("将 PDF 拖到这里，或点击选择文件").closest(".proof-upload-card")!;
  // 拖进根元素再拖进子元素：计数为 2，子元素 leave 后计数为 1，仍应高亮
  fireEvent.dragEnter(zone);
  fireEvent.dragEnter(zone.firstElementChild!);
  fireEvent.dragLeave(zone.firstElementChild!);
  expect(zone).toHaveAttribute("data-dragging", "true");
  expect(screen.getByText("松开鼠标，开始解析简历")).toBeInTheDocument();
  fireEvent.dragLeave(zone);
  expect(zone).not.toHaveAttribute("data-dragging");
  fireEvent.drop(zone, { dataTransfer: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] } });
  expect(await screen.findByText("synthetic.pdf")).toBeInTheDocument();
  expect(zone).not.toHaveAttribute("data-dragging");
  view.unmount();
});

it("shows upload requirements and data disclosures together", () => {
  const view = render(<ResumeUpload />);
  const rules = screen.getByRole("region", { name: "上传须知" });
  expect(within(rules).getAllByRole("listitem")).toHaveLength(6);
  expect(within(rules).getByText("每次仅支持上传一份 PDF 简历。")).toBeVisible();
  expect(within(rules).getByText("文件大小不超过 10 MB，页数为 1–6 页。")).toBeVisible();
  expect(within(rules).getByText("暂不支持加密文件，请先解除密码保护。")).toBeVisible();
  expect(within(rules).getByText("私有原件与草稿保留 30 天，到期自动删除。")).toBeVisible();
  expect(within(rules).getByText("作品集将附上原简历，请确认个人信息适合公开。")).toBeVisible();
  expect(screen.queryByText("查看数据与保留说明")).not.toBeInTheDocument();
  // 框内文案
  expect(screen.getByText("或按 Enter 选择文件")).toBeInTheDocument();
  expect(screen.queryByText("支持键盘 Enter 选择文件")).not.toBeInTheDocument();
  // 选中文件后右侧换成「解析会做什么」，上传须知卡不再同时出现（三条文案由后续用例覆盖）
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  expect(screen.getByRole("region", { name: "解析会做什么" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "上传须知" })).not.toBeInTheDocument();
  view.unmount();
});

it("explains a rejected upload with the readable copy and a hint", async () => {
  vi.mocked(resumeApi.upload).mockRejectedValue(Object.assign(new Error("PDF_PAGE_LIMIT"), { code: "PDF_PAGE_LIMIT" }));
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText(/✓ 页数/);
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("页数超出限制（> 6 页）。");
  expect(alert).toHaveTextContent("可以只导出包含经历的核心页面，或拆分后再上传。");
  // 上传阶段被拒：服务端没返回 fileId，「换一份文件」不出现；红框态给「重新选择文件」
  expect(screen.queryByRole("button", { name: "换一份文件" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "重新选择文件" })).toBeInTheDocument();
  view.unmount();
});

it("falls back to the server message when the errorCode is not in the readable table", async () => {
  // 未知 errorCode：不能崩、不能误查表，原样显示服务端 message
  vi.mocked(resumeApi.upload).mockRejectedValue(Object.assign(new Error("Quota exceeded"), { code: "SOME_NEW_CODE" }));
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText(/✓ 页数/);
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Quota exceeded");
  // 未知码既不暴露原始码，也没有操作提示
  expect(alert).not.toHaveTextContent("SOME_NEW_CODE");
  expect(alert).not.toHaveTextContent("提示：");
  view.unmount();
});

it("offers a clean restart after a failed parse", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-1");
  sessionStorage.setItem("burp-agent-file-id", "file-1");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", fileId: "file-1", status: "FAILED", errorCode: "PARSE_FAILED" });
  vi.mocked(resumeApi.cancel).mockResolvedValue({ status: "CANCELLED" });
  const view = render(<ResumeUpload />);
  expect(await screen.findByRole("alert")).toHaveTextContent("PARSE_FAILED");
  fireEvent.click(screen.getByRole("button", { name: "换一份文件" }));
  expect(resumeApi.cancel).toHaveBeenCalledWith("resume-1");
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "重新解析原 PDF" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "上传并解析简历 →" })).toBeDisabled();
  expect(sessionStorage.getItem("burp-agent-resume-id")).toBeNull();
  expect(sessionStorage.getItem("burp-agent-file-id")).toBeNull();
  view.unmount();
});

it("switches the step bar to step 2 while parsing and renders four steps with elapsed time", async () => {
  // 只伪造 Date：Testing Library 的 findBy/waitFor 在 vitest 下依赖真实 setInterval/setTimeout
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  try {
    // 服务端返回的 emptyPages 是空白页页码数组（packages/storage files.mjs），不是数字
    vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "file-1", pageCount: 2, emptyPages: [2, 4] });
    vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
    vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "parse_resume", progress: 35 });
    const view = render(<UploadPage />);
    fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
      target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
    });
    await screen.findByText(/✓ 页数/);
    fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
    // 上传期间也有 role=status 的进度句，按首行文案定位解析卡
    const card = (await screen.findByText(/已上传 synthetic\.pdf/)).closest<HTMLElement>('[role="status"]')!;
    expect(card).toHaveTextContent("已上传 synthetic.pdf（0.0MB · 2 页 · 未加密 · 含 2 页无文本层）");
    // 耗时区间移到副标题，进度行不再带「预计」
    expect(card).toHaveTextContent("约 35% · 已用时 0 秒");
    expect(card).not.toHaveTextContent("预计");
    const steps = within(card).getAllByRole("listitem");
    expect(steps).toHaveLength(4);
    expect(steps[0]).toHaveAttribute("data-state", "done");
    expect(steps[1]).toHaveAttribute("data-state", "done");
    expect(steps[2]).toHaveAttribute("data-state", "active");
    expect(steps[3]).not.toHaveAttribute("data-state");
    expect(within(card).getByRole("button", { name: "取消解析" })).toBeInTheDocument();
    expect(document.querySelectorAll(".proof-skeleton-card")).toHaveLength(10);
    // 每张卡三条线状 shimmer
    expect(document.querySelectorAll(".proof-skeleton-card .ln")).toHaveLength(30);
    expect(document.querySelector(".proof-parse-skeleton")).toHaveAttribute("aria-hidden", "true");
    // 进行中隐藏文件行与操作区，避免与卡内「取消解析」重复
    expect(document.querySelector(".proof-file-chip")).not.toBeInTheDocument();
    expect(document.querySelector(".proof-actions")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("listitem", { current: "step" })).toHaveTextContent("解析与补充"));
    act(() => { vi.setSystemTime(4000); });
    // 组件用真实 setInterval 每秒重算已用时；等一次 tick
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1100)); });
    expect(screen.getByRole("status")).toHaveTextContent("已用时 4 秒");
    view.unmount();
  } finally { vi.useRealTimers(); }
});

it("omits the blank-page note when the upload reports no blank pages", async () => {
  // 空数组是 truthy：不能把服务端的页码数组直接插进文案
  vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "file-1", pageCount: 1, emptyPages: [] });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "queued", progress: 5 });
  const view = render(<UploadPage />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText(/✓ 页数/);
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  expect(await screen.findByText(/已上传 synthetic\.pdf/)).toHaveTextContent("已上传 synthetic.pdf（0.0MB · 1 页 · 未加密）");
  expect(screen.queryByText(/页空白/)).not.toBeInTheDocument();
  view.unmount();
});

it("switches the step bar for a parse resumed after refresh without redirecting", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-1");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "verify_evidence", progress: 90 });
  const view = render(<UploadPage />);
  await waitFor(() => expect(screen.getByRole("listitem", { current: "step" })).toHaveTextContent("解析与补充"));
  const card = screen.getByRole("status");
  expect(card).toHaveTextContent("核对原文依据");
  // 刷新后没有文件信息：不显示体积与页数
  expect(card).toHaveTextContent("已上传 PDF（页数未知 · 未加密）");
  // verify_evidence 是第 3 步「核对原文依据」，前三行均已完成
  const steps = within(card).getAllByRole("listitem");
  expect(steps[1]).toHaveAttribute("data-state", "done");
  expect(steps[2]).toHaveAttribute("data-state", "done");
  expect(steps[3]).toHaveAttribute("data-state", "active");
  expect((globalThis as Record<string, unknown>).locationAssignSpy).not.toHaveBeenCalled();
  // 轮询中任务完成：刷新恢复的任务只给手动入口，仍不自动跳编辑器（下一轮轮询在 1.5s 后）
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "SUCCEEDED" });
  expect(await screen.findByRole("link", { name: /打开编辑器/ }, { timeout: 3000 })).toBeInTheDocument();
  expect(screen.queryByText("核对原文依据")).not.toBeInTheDocument();
  expect((globalThis as Record<string, unknown>).locationAssignSpy).not.toHaveBeenCalled();
  view.unmount();
});

it("switches the heading to the parsing copy while parsing and drops the estimate", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  try {
    vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "file-1", pageCount: 1 });
    vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
    vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "queued", progress: 5 });
    const view = render(<UploadPage />);
    const heading = () => document.querySelector(".proof-step-heading")!;
    expect(screen.getByRole("listitem", { current: "step" })).toHaveTextContent("上传简历");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("从你的经历开始制作作品集");
    expect(heading().querySelector("span")).toHaveTextContent("上传 PDF 简历，核对整理结果后再补充作品说明、链接和图片。");
    fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
      target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
    });
    await screen.findByText(/✓ 页数/);
    fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
    await screen.findByText(/已上传 synthetic\.pdf/);
    await waitFor(() => expect(screen.getByRole("listitem", { current: "step" })).toHaveTextContent("解析与补充"));
    expect(screen.getByRole("button", { name: "回到上一步" })).toBeVisible();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("正在整理你的经历…");
    expect(heading().querySelector("span")).toHaveTextContent("保持页面打开即可，整理完成后自动进入核对。");
    expect(screen.getByRole("status")).not.toHaveTextContent("预计");
    view.unmount();
  } finally { vi.useRealTimers(); }
});

it("90 秒后提示仍在处理并继续轮询，恢复的任务完成后仍可继续核对", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  try {
    sessionStorage.setItem("burp-agent-resume-id", "resume-1");
    vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "parse_resume", progress: 35 });
    const view = render(<ResumeUpload />);
    await screen.findByRole("status");
    // 89 秒：仍在轮询，无超时提示
    act(() => { vi.setSystemTime(89_000); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1600)); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // 91 秒只是等待提示，服务端尚在 RUNNING 时不能停止轮询或允许重复提交。
    act(() => { vi.setSystemTime(91_000); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1600)); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(document.querySelector('.proof-step-heading')).toHaveTextContent('整理时间比平时稍长');
    expect(screen.getByRole('status')).toHaveTextContent('AI 正在解析并整理简历');
    expect(screen.getByLabelText('选择或拖入 PDF 简历')).toBeDisabled();
    vi.mocked(resumeApi.status).mockResolvedValue({ resumeId:'resume-1',status:'SUCCEEDED' });
    expect(await screen.findByRole('link',{name:/继续核对/},{timeout:3000})).toBeInTheDocument();
    view.unmount();
  } finally { vi.useRealTimers(); }
});

it('本次上传超过 90 秒后完成仍自动进入编辑器，不重复上传或解析', async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(resumeApi.upload).mockResolvedValue({fileId:'file-slow',pageCount:1});
    vi.mocked(resumeApi.parse).mockResolvedValue({resumeId:'resume-slow',status:'QUEUED'});
    vi.mocked(resumeApi.status).mockResolvedValue({resumeId:'resume-slow',status:'RUNNING',stage:'parse_resume',progress:35});
    const view = render(<StrictMode><ResumeUpload /></StrictMode>);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('选择或拖入 PDF 简历'),{
        target:{files:[new File(['%PDF-synthetic'],'synthetic.pdf',{type:'application/pdf'})]}
      });
    });
    await act(async () => {fireEvent.click(screen.getByRole('button',{name:'上传并解析简历 →'}));});
    await act(async () => {await vi.advanceTimersByTimeAsync(91_500);});
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.querySelector('.proof-step-heading')).toHaveTextContent('整理时间比平时稍长');
    expect(screen.getByRole('status')).toHaveTextContent('AI 正在解析并整理简历');
    vi.mocked(resumeApi.status).mockResolvedValue({resumeId:'resume-slow',status:'SUCCEEDED'});
    await act(async () => {await vi.advanceTimersByTimeAsync(1500);});
    expect((globalThis as Record<string,unknown>).locationAssignSpy).toHaveBeenCalledWith('/editor/resume-slow');
    expect(resumeApi.upload).toHaveBeenCalledTimes(1);
    expect(resumeApi.parse).toHaveBeenCalledTimes(1);
    view.unmount();
  } finally {vi.useRealTimers();}
});

it("shows a file chip with the preflight page count and gates the upload until it finishes", async () => {
  let resolve!: (value: { pageCount: number }) => void;
  vi.mocked(preflightPdf).mockReturnValue(new Promise((r) => { resolve = r; }));
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  // 预检中：拖拽框收起，chip 显示检查中，主按钮禁用
  expect(document.querySelector(".proof-upload-card")).not.toBeInTheDocument();
  expect(screen.getByText("正在检查文件…")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "上传并解析简历 →" })).toBeDisabled();
  resolve({ pageCount: 3 });
  expect(await screen.findByText("✓ 页数 3 / 6 · 未加密")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "上传并解析简历 →" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "移除文件" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "再看看别的文件" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "重新选择" })).toBeInTheDocument();
  // 副文案切 Mockup 的已选态
  expect(document.querySelector(".proof-step-heading span")).toHaveTextContent("文件已通过校验，确认无误后开始解析。");
  // 拖拽框收起后 input 仍在 DOM 里
  expect(screen.getByLabelText(/选择或拖入 PDF 简历/)).toBeInTheDocument();
  view.unmount();
});

it("keeps the second file when the first file's preflight resolves late", async () => {
  const resolvers: Array<(value: { pageCount: number }) => void> = [];
  // 每次调用都要一个新的未决 promise，所以用 mockImplementation 而非 mockReturnValue
  vi.mocked(preflightPdf).mockImplementation(() => new Promise((r) => { resolvers.push(r); }));
  const view = render(<ResumeUpload />);
  const input = screen.getByLabelText(/选择或拖入 PDF 简历/);
  fireEvent.change(input, { target: { files: [new File(["%PDF-a"], "a.pdf", { type: "application/pdf" })] } });
  fireEvent.change(input, { target: { files: [new File(["%PDF-b"], "b.pdf", { type: "application/pdf" })] } });
  resolvers[0]({ pageCount: 9 });
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByText("✓ 页数 9 / 6 · 未加密")).not.toBeInTheDocument();
  resolvers[1]({ pageCount: 2 });
  expect(await screen.findByText("✓ 页数 2 / 6 · 未加密")).toBeInTheDocument();
  expect(screen.getByText("b.pdf")).toBeInTheDocument();
  view.unmount();
});

it("returns to the empty state after removing the file and accepts another drop", async () => {
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 1 });
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText("✓ 页数 1 / 6 · 未加密");
  fireEvent.click(screen.getByRole("button", { name: "移除文件" }));
  const zone = screen.getByText("将 PDF 拖到这里，或点击选择文件").closest(".proof-upload-card")!;
  expect(zone).not.toHaveAttribute("data-dragging");
  expect(screen.queryByText("synthetic.pdf")).not.toBeInTheDocument();
  fireEvent.drop(zone, { dataTransfer: { files: [new File(["%PDF-next"], "next.pdf", { type: "application/pdf" })] } });
  expect(await screen.findByText("✓ 页数 1 / 6 · 未加密")).toBeInTheDocument();
  expect(screen.getByText("next.pdf")).toBeInTheDocument();
  view.unmount();
});

it("describes what parsing does with the Mockup copy and the module-level third line", async () => {
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 1 });
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText("✓ 页数 1 / 6 · 未加密");
  const guide = screen.getByRole("region", { name: "解析会做什么" });
  expect(within(guide).getByText("提取 PDF 文本，按模块整理（经历 / 项目 / 技能…）")).toBeInTheDocument();
  expect(within(guide).getByText("逐条对照 PDF 原文核验内容")).toBeInTheDocument();
  // 解析页已不再逐条显示原文摘录，上传页不能再承诺「可回溯到 PDF 页码」
  expect(within(guide).queryByText(/原文对照/)).toBeNull();
  expect(within(guide).getByText("显示的模块内全部条目进入作品集，低置信度条目需核对")).toBeInTheDocument();
  expect(within(guide).queryByText(/勾选/)).not.toBeInTheDocument();
  view.unmount();
});

it("turns the drop zone red with the banner above it when preflight rejects the page count", async () => {
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 28 });
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "full_profile.pdf", { type: "application/pdf" })] }
  });
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("页数超出限制（28 页 > 6 页）。");
  expect(alert).toHaveTextContent("可以只导出包含经历的核心页面，或拆分后再上传。");
  const zone = document.querySelector(".proof-upload-card")!;
  expect(zone).toHaveAttribute("data-error", "true");
  expect(zone).toHaveTextContent("full_profile.pdf · 0.0MB · 28 页");
  // 横幅在拖拽框上方
  expect(alert.compareDocumentPosition(zone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.querySelector(".proof-step-heading span")).toHaveTextContent("选中的文件未通过校验，修正后即可继续。");
  // 按钮与右栏
  expect(screen.getByRole("button", { name: "重新选择文件" })).toBeInTheDocument();
  expect(screen.getByText("了解如何压缩 PDF")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "上传并解析简历 →" })).not.toBeInTheDocument();
  const common = screen.getByRole("region", { name: "常见校验失败" });
  expect(within(common).getByText("加密")).toBeInTheDocument();
  expect(within(common).getByText("请先解除 PDF 密码保护再上传")).toBeInTheDocument();
  expect(within(common).getByText("超限")).toBeInTheDocument();
  expect(within(common).getByText("文件 > 10MB 或页数 > 6 页")).toBeInTheDocument();
  expect(within(common).getByText("扫描版")).toBeInTheDocument();
  expect(within(common).getByText("扫描版 PDF 会直接尝试读取页面图像，请确保文字清晰。")).toBeInTheDocument();
  view.unmount();
});

it("rejects an encrypted PDF from preflight with the same red state", async () => {
  vi.mocked(preflightPdf).mockRejectedValue(Object.assign(new Error("PDF_ENCRYPTED"), { code: "PDF_ENCRYPTED" }));
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "locked.pdf", { type: "application/pdf" })] }
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("不支持加密 PDF，请解除密码后重新上传。");
  expect(document.querySelector(".proof-upload-card")).toHaveAttribute("data-error", "true");
  // 加密不是超限，不给「了解如何压缩 PDF」
  expect(screen.queryByText("了解如何压缩 PDF")).not.toBeInTheDocument();
  view.unmount();
});

it("keeps the red state when the server rejects a file preflight let through", async () => {
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 2 });
  vi.mocked(resumeApi.upload).mockRejectedValue(Object.assign(new Error("PDF_PAGE_LIMIT"), { code: "PDF_PAGE_LIMIT" }));
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText("✓ 页数 2 / 6 · 未加密");
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  // 服务端口径：无实际页数，用不带 N 的主句
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("页数超出限制（> 6 页）。");
  expect(document.querySelector(".proof-upload-card")).toHaveAttribute("data-error", "true");
  expect(screen.getByRole("region", { name: "常见校验失败" })).toBeInTheDocument();
  view.unmount();
});

it("names the retry button after the original PDF when a restored parse has failed", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-1");
  sessionStorage.setItem("burp-agent-file-id", "file-1");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", fileId: "file-1", status: "FAILED", errorCode: "PARSE_FAILED" });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  const view = render(<ResumeUpload />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Agent 解析未完成（PARSE_FAILED），可重试。");
  // 刷新恢复：无文件，按钮集是解析失败那组
  expect(screen.getByRole("button", { name: "重新解析原 PDF" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "换一份文件" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重新选择文件" })).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "常见校验失败" })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("正在整理你的经历…");
  expect(document.querySelector(".proof-step-heading span")).toHaveTextContent("解析未完成，可在下方重试或换一份文件。");
  fireEvent.click(screen.getByRole("button", { name: "重新解析原 PDF" }));
  await waitFor(() => expect(resumeApi.parse).toHaveBeenCalledWith("file-1", false));
  view.unmount();
});

it("keeps the retry entry when the upload fails without a validation code", async () => {
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 2 });
  // 网络错误等服务端拒绝以外的失败没有 code：不是文件的问题，不能把用户困在红框态
  vi.mocked(resumeApi.upload).mockRejectedValue(new Error("上传失败，请检查网络后重试。"));
  const view = render(<ResumeUpload />);
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), {
    target: { files: [new File(["%PDF-synthetic"], "synthetic.pdf", { type: "application/pdf" })] }
  });
  await screen.findByText("✓ 页数 2 / 6 · 未加密");
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("上传失败，请检查网络后重试。");
  // 文件行仍在、主按钮可重试、不出现红框态的按钮集与右栏卡
  expect(screen.getByText("synthetic.pdf")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "上传并解析简历 →" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "重新选择文件" })).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "常见校验失败" })).not.toBeInTheDocument();
  expect(document.querySelector(".proof-upload-card")).not.toBeInTheDocument();
  expect(document.querySelector(".proof-step-heading span")).toHaveTextContent("文件已通过校验，确认无误后开始解析。");
  view.unmount();
});

// 在途预检：每次调用返回新的未决 promise，由测试决定何时完成
function pendingPreflight() {
  const pending: Array<{ resolve: (value: { pageCount: number }) => void }> = [];
  vi.mocked(preflightPdf).mockImplementation(() => new Promise((resolve) => { pending.push({ resolve }); }));
  return pending;
}
const choosePdf = (name: string, bytes: string | ArrayBuffer = "%PDF-synthetic") =>
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), { target: { files: [new File([bytes], name, { type: "application/pdf" })] } });
const chooseTxt = () =>
  fireEvent.change(screen.getByLabelText(/选择或拖入 PDF 简历/), { target: { files: [new File(["plain"], "notes.txt", { type: "text/plain" })] } });
const flush = () => act(async () => { await Promise.resolve(); });

it("ignores the first file's late preflight after an oversized file replaces it", async () => {
  const pending = pendingPreflight();
  const view = render(<ResumeUpload />);
  choosePdf("a.pdf");
  // 第二个文件超体积：同步进红框态，不发预检
  choosePdf("big.pdf", new ArrayBuffer(11_000_000));
  expect(await screen.findByRole("alert")).toHaveTextContent("文件超过 10MB（10.5MB）。");
  expect(pending).toHaveLength(1);
  pending[0].resolve({ pageCount: 7 });
  await flush();
  // 第一份文件的页数不能串到第二份文件的红框上
  const zone = document.querySelector(".proof-upload-card")!;
  expect(zone).toHaveAttribute("data-error", "true");
  expect(zone).toHaveTextContent("big.pdf · 10.5MB");
  expect(zone).not.toHaveTextContent("7 页");
  expect(screen.queryByText(/页数 7 \/ 6/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "重新选择文件" })).toBeInTheDocument();
  view.unmount();
});

it("ignores the first file's late preflight after a non-PDF replaces it", async () => {
  const pending = pendingPreflight();
  const view = render(<ResumeUpload />);
  choosePdf("a.pdf");
  // 非 PDF 只能从拖拽或选择器的「所有文件」进来
  chooseTxt();
  expect(await screen.findByRole("alert")).toHaveTextContent("请选择 PDF 文件。");
  pending[0].resolve({ pageCount: 28 });
  await flush();
  // 第一份文件的超限结果不能覆盖「请选择 PDF 文件」
  expect(screen.getByRole("alert")).toHaveTextContent("请选择 PDF 文件。");
  expect(screen.queryByText(/页数超出限制/)).not.toBeInTheDocument();
  const zone = document.querySelector(".proof-upload-card")!;
  expect(zone).not.toHaveAttribute("data-error");
  expect(zone).toHaveTextContent("将 PDF 拖到这里，或点击选择文件");
  view.unmount();
});

it("ignores a late preflight after the file is removed", async () => {
  const pending = pendingPreflight();
  const view = render(<ResumeUpload />);
  choosePdf("a.pdf");
  // 预检未完成也能移除
  fireEvent.click(screen.getByRole("button", { name: "移除文件" }));
  pending[0].resolve({ pageCount: 28 });
  await flush();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  const zone = document.querySelector(".proof-upload-card")!;
  expect(zone).not.toHaveAttribute("data-error");
  expect(zone).toHaveTextContent("将 PDF 拖到这里，或点击选择文件");
  view.unmount();
});

it("turns the drop zone red for an oversized file before any preflight runs", () => {
  const view = render(<ResumeUpload />);
  fireEvent.drop(document.querySelector(".proof-upload-card")!, {
    dataTransfer: { files: [new File([new Uint8Array(11_000_000)], "big.pdf", { type: "application/pdf" })] }
  });
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("文件超过 10MB（10.5MB）。");
  expect(alert).toHaveTextContent("可以压缩图片或拆分后再上传。");
  const zone = document.querySelector(".proof-upload-card")!;
  expect(zone).toHaveAttribute("data-error", "true");
  expect(zone).toHaveTextContent("big.pdf · 10.5MB");
  expect(alert.compareDocumentPosition(zone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("button", { name: "重新选择文件" })).toBeInTheDocument();
  expect(screen.getByText("了解如何压缩 PDF")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "上传并解析简历 →" })).not.toBeInTheDocument();
  expect(screen.getByRole("region", { name: "常见校验失败" })).toBeInTheDocument();
  expect(document.querySelector(".proof-step-heading span")).toHaveTextContent("选中的文件未通过校验，修正后即可继续。");
  expect(preflightPdf).not.toHaveBeenCalled();
  view.unmount();
});

it("clears the previous file when a non-PDF is chosen instead", async () => {
  const view = render(<ResumeUpload />);
  choosePdf("a.pdf");
  await screen.findByText("✓ 页数 2 / 6 · 未加密");
  chooseTxt();
  expect(screen.getByRole("alert")).toHaveTextContent("请选择 PDF 文件。");
  // 上一份文件的状态一并清掉：chip 收起、拖拽框回到空态而不是红框
  expect(screen.queryByText("a.pdf")).not.toBeInTheDocument();
  const zone = document.querySelector(".proof-upload-card")!;
  expect(zone).not.toHaveAttribute("data-error");
  expect(zone).toHaveTextContent("将 PDF 拖到这里，或点击选择文件");
  expect(screen.queryByRole("button", { name: "移除文件" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "上传并解析简历 →" })).toBeDisabled();
  view.unmount();
});

it("lets the server validate when the preflight itself cannot run", async () => {
  // pdf.js chunk 加载不到（部署后旧标签页）等基础设施失败：不是文件的问题，不进红框
  vi.mocked(preflightPdf).mockRejectedValue(Object.assign(new Error("PREFLIGHT_UNAVAILABLE"), { code: "PREFLIGHT_UNAVAILABLE" }));
  vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "file-1", pageCount: 2 });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "queued", progress: 5 });
  const view = render(<ResumeUpload />);
  choosePdf("synthetic.pdf");
  expect(await screen.findByText("未能预检，上传后由服务端校验")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重新选择文件" })).not.toBeInTheDocument();
  expect(document.querySelector(".proof-upload-card")).not.toBeInTheDocument();
  expect(screen.queryByText(/未加密/)).not.toBeInTheDocument();
  expect(document.querySelector(".proof-step-heading span")).toHaveTextContent("上传 PDF 简历，核对整理结果后再补充作品说明、链接和图片。");
  // 主按钮放行，点击后正常上传，由服务端做最终校验
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  await waitFor(() => expect(resumeApi.upload).toHaveBeenCalledTimes(1));
  view.unmount();
});

it("keeps the data notice in the sidebar until parsing starts", async () => {
  vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "file-1", pageCount: 2 });
  vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "classify_sections", progress: 45 });
  const view = render(<ResumeUpload />);
  const sidebar = screen.getByRole("complementary");
  expect(within(sidebar).getByText(/私有原件与草稿保留 30 天/)).toBeVisible();
  choosePdf("synthetic.pdf");
  await screen.findByText(/✓ 页数/);
  const notice = within(sidebar).getByRole("region", { name: "数据与保留说明" });
  expect(within(notice).getByText(/私有原件与草稿保留 30 天/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
  await screen.findByText(/已上传 synthetic\.pdf/);
  expect(screen.queryByRole("region", { name: "数据与保留说明" })).not.toBeInTheDocument();
  view.unmount();
});

// upload.html：校验失败的两个出口放在红框内部，不再占下方操作区
it("moves the validation-failure actions inside the red drop zone", async () => {
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 28 });
  const view = render(<ResumeUpload />);
  choosePdf("full_profile.pdf");
  await screen.findByRole("alert");
  const zone = document.querySelector<HTMLElement>(".proof-upload-card[data-error]")!;
  expect(within(zone).getByRole("button", { name: "重新选择文件" })).toBeInTheDocument();
  expect(within(zone).getByText("了解如何压缩 PDF")).toBeInTheDocument();
  expect(document.querySelector(".proof-actions")).not.toBeInTheDocument();
  view.unmount();
});

// upload.html .tip-list：每条规则前带装饰性 ✓，三条「解析会做什么」前带序号
it("leads each rule with a decorative key", async () => {
  const view = render(<ResumeUpload />);
  const rules = screen.getByRole("region", { name: "上传须知" });
  const checks = rules.querySelectorAll(".proof-rule-key");
  expect(checks).toHaveLength(6);
  expect(checks[0]).toHaveAttribute("aria-hidden", "true");
  expect(checks[0]).toHaveTextContent("✓");
  choosePdf("synthetic.pdf");
  const what = await screen.findByRole("region", { name: "解析会做什么" });
  expect(Array.from(what.querySelectorAll(".proof-rule-key")).map((key) => key.textContent)).toEqual(["1", "2", "3"]);
  view.unmount();
});

// upload.html .upload-steps：每步带 20px 圆形状态图标（✓ / ◌ / 序号），百分比右对齐
it("renders each parse step with a round status icon and right-aligns the percentage", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  try {
    vi.mocked(resumeApi.upload).mockResolvedValue({ fileId: "file-1", pageCount: 2 });
    vi.mocked(resumeApi.parse).mockResolvedValue({ resumeId: "resume-1", status: "QUEUED" });
    vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "parse_resume", progress: 35 });
    const view = render(<ResumeUpload />);
    choosePdf("synthetic.pdf");
    await screen.findByText(/✓ 页数/);
    fireEvent.click(screen.getByRole("button", { name: "上传并解析简历 →" }));
    const card = (await screen.findByText(/已上传 synthetic\.pdf/)).closest<HTMLElement>('[role="status"]')!;
    const icons = Array.from(card.querySelectorAll(".proof-parse-steps .proof-step-dot"));
    expect(icons.map((icon) => icon.textContent)).toEqual(["✓", "✓", "◌", "4"]);
    expect(icons.every((icon) => icon.hasAttribute("aria-hidden"))).toBe(true);
    expect(within(card).getByText(/约 35% · 已用时 0 秒/)).toHaveClass("proof-parse-pct");
    view.unmount();
  } finally { vi.useRealTimers(); }
});

// upload.html：chip 里「重新选择」是实心小按钮，「✕」是方形图标按钮；「再看看别的文件」与主按钮同为实心
it("uses a small solid button and a square icon button in the file chip", async () => {
  const view = render(<ResumeUpload />);
  choosePdf("synthetic.pdf");
  await screen.findByText(/✓ 页数/);
  expect(screen.getByRole("button", { name: "重新选择" })).toHaveClass("proof-button--sm");
  expect(screen.getByRole("button", { name: "移除文件" })).toHaveClass("proof-icon-button");
  expect(screen.getByRole("button", { name: "再看看别的文件" })).not.toHaveClass("proof-button--quiet");
  view.unmount();
});

it("discloses external page-image parsing before upload", () => {
  const view = render(<ResumeUpload />);
  expect(screen.queryByText(/模型供应商处理/)).toBeNull();
  const notice = screen.getByRole("region", { name: "上传须知" });
  expect(within(notice).getAllByRole("listitem").every(item => item.textContent.endsWith("。"))).toBe(true);
  expect(notice.textContent).not.toMatch(/本机 OCR|供应商|网站附件独立|HR 可直接下载|随时提前删除/);
  expect(notice.textContent).toContain("整页图像及必要文字将发送至外部解析服务。");
  expect(notice.textContent).not.toMatch(/OpenAI|智谱|硅基流动/);
  view.unmount();
});

// 刷新恢复的解析没有本地文件，但解析进行中不该再露出拖拽框（否则看着像还能再投一份）
it("hides the drop zone while a restored parse is running without a local file", async () => {
  sessionStorage.setItem("burp-agent-resume-id", "resume-1");
  vi.mocked(resumeApi.status).mockResolvedValue({ resumeId: "resume-1", status: "RUNNING", stage: "verify_evidence", progress: 90 });
  const view = render(<UploadPage />);
  await screen.findByRole("status");
  expect(document.querySelector(".proof-upload-card")).toBeNull();
  view.unmount();
});

// 隐藏的 file input（opacity:0，仍在 Tab 顺序里）只在拖拽框可见时可聚焦；chip 态下「重新选择」按钮已能打开它，否则 Tab 会多停一站
it("keeps the hidden file input in the tab order only while the drop zone is visible", async () => {
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 28 });
  const view = render(<ResumeUpload />);
  const input = document.getElementById("proof-upload-input") as HTMLInputElement;
  // 空态：拖拽框可见，键盘可达
  expect(input).toHaveAttribute("tabindex", "0");
  fireEvent.change(input, { target: { files: [new File(["%PDF-synthetic"], "a.pdf", { type: "application/pdf" })] } });
  // 校验失败态：红框可见，键盘仍可达
  await screen.findByRole("alert");
  expect(input).toHaveAttribute("tabindex", "0");
  vi.mocked(preflightPdf).mockResolvedValue({ pageCount: 3 });
  fireEvent.change(input, { target: { files: [new File(["%PDF-synthetic"], "b.pdf", { type: "application/pdf" })] } });
  await screen.findByText("✓ 页数 3 / 6 · 未加密");
  // chip 态：拖拽框收起，input 退出 Tab 顺序
  expect(document.querySelector(".proof-upload-card")).toBeNull();
  expect(input).toHaveAttribute("tabindex", "-1");
  view.unmount();
});
