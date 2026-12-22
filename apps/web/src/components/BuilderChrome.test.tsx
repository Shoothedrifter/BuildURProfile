import { expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { paymentApi } from "../lib/paymentApi";
import { BuilderChrome, CopyableInput, ProjectRecoveryId, WorkflowProgress } from "./BuilderChrome";

it("shows the product logo in the nav and the footer", () => {
  render(<BuilderChrome phase="quiz" projectCount={0} onHome={() => {}} onProjects={() => {}}>
    <p>content</p>
  </BuilderChrome>);
  const progress = within(screen.getByRole("banner")).getByRole("navigation", { name: "生成进度" });
  expect(within(progress).queryByRole("link")).toBeNull();
  expect(within(progress).queryByRole("button")).toBeNull();
  const logos = screen.getAllByRole("img", { name: "BuildURProfile" });
  expect(logos).toHaveLength(2);
  logos.forEach((logo) => expect(logo).toHaveAttribute("src", "/logo.png"));
});

it("按产品设计呈现四步流程，分享与付费并入生成网站", () => {
  render(<WorkflowProgress phase="result" />);
  expect(screen.getAllByRole("listitem").map((item) => item.textContent))
    .toEqual(["1 上传简历", "2 解析与补充", "3 挑选风格", "4 生成网站"]);
  expect(screen.getByRole("listitem", { current: "step" })).toHaveTextContent("生成网站");
});

it("landing 阶段不点亮任何流程步骤", () => {
  render(<WorkflowProgress phase="landing" />);
  expect(screen.queryByRole("listitem", { current: "step" })).not.toBeInTheDocument();
});

it("renders ProjectRecoveryId as a unified delivery card with an icon copy button", async () => {
  const show = vi.spyOn(paymentApi, "showRecoveryId").mockResolvedValueOnce({ recoveryId: "BURP-test-recovery-id" });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    render(<ProjectRecoveryId projectId="project-1" />);
    expect(screen.getByRole("heading", { name: "项目恢复ID" })).toBeVisible();
    expect(screen.getByText("请妥善保存。清除网站 Cookie 或更换浏览器后，可用它恢复作品草稿和购买资格。持有该 ID 的人可以接管项目。")).toBeVisible();
    const input = await screen.findByRole("textbox", { name: "项目恢复 ID" });
    expect(input).toHaveValue("BURP-test-recovery-id");
    const copyButton = screen.getByRole("button", { name: "复制项目恢复 ID" });
    fireEvent.click(copyButton);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("BURP-test-recovery-id"));
    await waitFor(() => expect(copyButton).toHaveAttribute("data-copied", "true"));
    expect(screen.getByRole("status")).toHaveTextContent("已复制");
  } finally {
    show.mockRestore();
  }
});

it("selects the read-only input value when CopyableInput onCopy reports failure", async () => {
  const onCopy = vi.fn().mockResolvedValue(false);
  render(<CopyableInput label="分享链接" copyLabel="复制分享链接" value="https://burp.marshuni.fun/#share=abc" onCopy={onCopy} />);
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "分享链接" });
  const select = vi.spyOn(input, "select");
  const copyButton = screen.getByRole("button", { name: "复制分享链接" });
  fireEvent.click(copyButton);
  await waitFor(() => expect(onCopy).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(select).toHaveBeenCalled());
  expect(copyButton).not.toHaveAttribute("data-copied");
});
