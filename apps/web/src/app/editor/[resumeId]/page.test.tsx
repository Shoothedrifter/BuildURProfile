import { beforeEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fixture from "../../../../../../packages/contracts/fixtures/resume-draft.v1.json";
import { normalizeResumeDraft, projectConfirmedResumeV3, validateResumeDraftV2 } from "../../../../../../packages/contracts/src/resume-draft";
import sourceFixture from "../../../../../../packages/contracts/fixtures/resume-source.v1.json";
import ResumeEditorPage from "./page";
import { resumeApi } from "../../../lib/resumeApi";
import * as localDraft from "../../../lib/resumeLocalDraft";
import { SOURCE_PANEL_WIDTH_KEY } from "../../../components/SourceColumnResizer";

vi.mock("../../../lib/resumeApi", () => ({ resumeApi: {
  read: vi.fn(), save: vi.fn(), remove: vi.fn(), blocks: vi.fn(),
  createCandidate:vi.fn(),candidate:vi.fn(),applyCandidate:vi.fn(),cancelCandidate:vi.fn(),
  versions:vi.fn().mockResolvedValue({versions:[]}),version:vi.fn(),restore:vi.fn(),
  // 作品图库已下线：保留空替身只为断言页面不再请求未保存图片
  pendingImages: vi.fn(),
  uploadImage: vi.fn(), deleteImage: vi.fn().mockResolvedValue({ok:true}),
  sourceUrl: (id: string) => `/api/resumes/${id}/source`,
  imageUrl: (id: string, imageId: string) => `/api/resumes/${id}/images/${imageId}`
} }));

// 在 fixture 基础上注入若干项目条目，便于验证模块折叠、低置信度条目与条目操作
function draftWithProjects(itemCount: number, needsReview = false, sourceBlockIds: string[] = []) {
  const draft = structuredClone(fixture);
  const projects = draft.sections.find((section) => section.kind === "projects")!;
  projects.items = Array.from({ length: itemCount }, (_, index) => ({
    itemId: `proj-${index + 1}`, order: index, title: `项目 ${index + 1}`, details: "描述",
    facts: [], sourceBlockIds, confidence: needsReview && index === 0 ? 0.42 : 1,
    segmentationConfidence: 1, needsReview: needsReview && index === 0, included: true, origin: "agent"
  }));
  return draft;
}

const checklist = () => within(screen.getByRole("navigation", { name: "模块核对清单" }));
const toggleSupplements = (entry: HTMLElement) =>
  fireEvent.click(within(entry).getByText("补充内容（单击以收缩/展开）"));
function moveTo(label: string, destination: string) {
  const entry = within(screen.getByRole("article", { name: `${label}条目 1` }));
  fireEvent.click(entry.getByRole("button", { name: "+ 移动到" }));
  const choices = within(entry.getByRole("group", { name: `移动${label}条目 1 到其他模块` }));
  fireEvent.click(choices.getByRole("button", { name: destination }));
}


// 在 draftWithProjects 基础上给第一条项目注入详情原文，使其出现 AI 建议卡；patch 可再覆盖原文、facts 等。
// 带原文的 Agent 条目必然引用来源块：没有 sourceBlockIds 的 Agent 条目过不了确认时的投影校验
function draftWithSource(patch: Record<string, unknown> = {}) {
  const draft = draftWithProjects(1, false, ["block-1"]);
  Object.assign(draft.sections.find((section) => section.kind === "projects")!.items[0] as Record<string, unknown>,
    { sourceText: "PDF 原文第一行\nPDF 原文第二行", ...patch });
  return draft;
}
const SOURCE = "PDF 原文第一行\nPDF 原文第二行";

// 读取给定草稿并展开项目经历，返回第一条条目。默认按 StrictMode 渲染：npm run dev 就是这个模式，渲染与 updater 会被重复调用
async function openFirstProject(draft: unknown, { strict = true }: { strict?: boolean } = {}) {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, saved) => ({ draft: saved, revision: 1, expiresAt: "" }));
  const page = <ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />;
  render(strict ? <StrictMode>{page}</StrictMode> : page);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  return screen.getByRole("article", { name: "项目经历条目 1" });
}
// 第一次保存草稿时，项目经历第一条的实际落盘内容
const savedProject = () => vi.mocked(resumeApi.save).mock.calls[0][1].sections[5].items[0];

it("shows semantic review warnings even when source extraction confidence is high", async () => {
  const entry = await openFirstProject(draftWithSource({confidence:1,segmentationConfidence:1,needsReview:true}));
  expect(within(entry).getByText(/模块归属或条目划分需核对/)).toBeInTheDocument();
  expect(within(entry).queryByText(/分类\s*100%|拆条\s*100%/)).toBeNull();
});

it("presents source-only fallback as editable original text without an empty AI suggestion", async () => {
  const entry = await openFirstProject(draftWithSource({details:SOURCE,confidence:.5,needsReview:true}));
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue(SOURCE);
  expect(within(entry).queryByText("AI 建议")).toBeNull();
  expect(within(entry).getByText(/AI 识别置信度较低/)).toBeInTheDocument();
  expect(within(entry).queryByText(/分类\s*50%|拆条\s*100%/)).toBeNull();
});

// jsdom 挂在 window 上的虚拟控制台（私有）：只用到接手 jsdomError 所需的三个方法
type VirtualConsole = {
  listeners(event: string): ((error: Error) => void)[];
  removeAllListeners(event: string): unknown;
  on(event: string, listener: (error: Error) => void): unknown;
};
// 「确认并选择风格」会跳转 /style/:id。jsdom 的 location.assign 无法替身（实例上不可重定义），导航只会在
// 虚拟控制台报「未实现」。run 里触发跳转后，这里既确认页面确实发起了导航，也不让这条消息漏进测试输出
async function expectNavigation(run: () => Promise<void>) {
  const virtualConsole = (window as unknown as { _virtualConsole: VirtualConsole })._virtualConsole;
  const forwarded = virtualConsole.listeners("jsdomError");
  virtualConsole.removeAllListeners("jsdomError");
  const jsdomErrors: string[] = [];
  virtualConsole.on("jsdomError", (error) => jsdomErrors.push(error.message));
  try {
    await run();
    await waitFor(() => expect(jsdomErrors.join("\n")).toMatch(/navigation/));
  } finally {
    virtualConsole.removeAllListeners("jsdomError");
    for (const listener of forwarded) virtualConsole.on("jsdomError", listener);
  }
}

beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(resumeApi.read).mockReset();
  vi.mocked(resumeApi.save).mockReset();
  vi.mocked(resumeApi.createCandidate).mockReset();
  vi.mocked(resumeApi.candidate).mockReset();
  vi.mocked(resumeApi.applyCandidate).mockReset();
  vi.mocked(resumeApi.versions).mockReset().mockResolvedValue({versions:[]});
  // 原文摘录是辅助信息，默认给空列表；需要对照的测试自行覆盖
  vi.mocked(resumeApi.blocks).mockReset();
  vi.mocked(resumeApi.blocks).mockResolvedValue({ blocks: [] });
  vi.mocked(resumeApi.uploadImage).mockReset();
  vi.mocked(resumeApi.deleteImage).mockClear();
  vi.mocked(resumeApi.pendingImages).mockClear();
});

it("keeps one editable identity form when the parsed basic section is empty", async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections[0].items = [];
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: "" }));
  const view = render(<StrictMode><ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} /></StrictMode>);
  const entry = within(await screen.findByRole("article", { name: "基本信息条目" }));
  expect(entry.getAllByRole("textbox")).toHaveLength(3);
  expect(entry.getByLabelText("姓名")).toHaveValue("");
  fireEvent.change(entry.getByLabelText("姓名"), { target: { value: "合成作者" } });
  fireEvent.change(entry.getByLabelText("邮箱"), { target: { value: "manual@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1];
  expect(saved.sections[0].items).toHaveLength(1);
  expect(projectConfirmedResumeV3(saved).profile.email).toBe("manual@example.test");
  view.unmount();
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: saved, revision: 2, expiresAt: "" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  expect(await screen.findByLabelText("邮箱")).toHaveValue("manual@example.test");
});

it("shows the first published identity value and keeps old private records when clearing it", async () => {
  const draft = normalizeResumeDraft(fixture);
  const [primary] = draft.sections[0].items;
  primary.title = "私有标题";
  primary.details = "私有呈现内容";
  primary.sourceText = "旧私有原文";
  primary.supplements = { text: "旧补充", links: [], images: [{ imageId: "private_image", caption: "" }] };
  const phone = primary.facts.find(fact => fact.key === "phone")!;
  phone.value = "PRIVATE_PHONE";
  phone.included = false;
  const duplicate = { ...primary, itemId: "old-copy", order: 1,
    title: "后续标题", facts: [{ key: "email", label: "邮箱", value: "old@example.test", included: true }] };
  delete duplicate.supplements;
  draft.sections[0].items.unshift(duplicate);
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: "" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const entry = within(await screen.findByRole("article", { name: "基本信息条目" }));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.queryByText("已识别 2 条")).toBeNull();
  expect(entry.queryByLabelText(/标题|呈现内容/)).toBeNull();
  expect(entry.getByLabelText("邮箱")).toHaveValue("synthetic@example.test");
  expect(entry.getByLabelText("电话")).toHaveValue("");
  expect(entry.queryByDisplayValue("PRIVATE_PHONE")).toBeNull();
  expect(entry.queryByLabelText(/详情原文|文字补充/)).toBeNull();
  expect(entry.queryByRole("checkbox")).toBeNull();
  expect(entry.queryByRole("button", { name: /添加字段|移动到|删除条目/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "添加基本信息" })).toBeNull();
  expect(JSON.stringify(projectConfirmedResumeV3(draft))).not.toMatch(/old@example.test|私有标题|私有呈现内容/);
  fireEvent.change(entry.getByLabelText("邮箱"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1];
  expect(saved.sections[0].items).toHaveLength(2);
  expect(saved.sections[0].items.find(item => item.order === 0)).toMatchObject({
    title: "私有标题", details: "私有呈现内容", sourceText: "旧私有原文", supplements: primary.supplements, facts: expect.arrayContaining([
      expect.objectContaining({ key: "phone", value: "PRIVATE_PHONE", included: false })
    ])
  });
  expect(saved.sections[0].items.find(item => item.order === 1)?.facts[0])
    .toMatchObject({ key: "email", value: "old@example.test", included: false });
  expect(() => projectConfirmedResumeV3(saved)).toThrow(/Name and email or phone required/);
});

it('reorders modules and lets the user split a project at a paragraph boundary', async () => {
  const draft = normalizeResumeDraft(fixture);
  const project = {...draft.sections[0].items[0],itemId:'project-one',order:0,
    title:'项目',details:'设计系统\n\n交互实现',included:true};
  draft.sections.find(section => section.kind === 'projects')!.items = [project];
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:'2026-12-09T00:00:00Z'});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,next) => ({draft:next,revision:2,expiresAt:'2026-12-09T00:00:00Z'}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  const projectHeading = await screen.findByRole('heading',{name:'项目经历'});
  const projectSection = projectHeading.closest('section')!;
  const projectLink = checklist().getByRole("button", { name: /项目经历/ });
  projectLink.focus();
  fireEvent.keyDown(projectLink, { key: "ArrowUp" });
  expect(projectLink).toHaveFocus();
  fireEvent.click(projectLink);
  fireEvent.click(within(projectSection).getByRole('button',{name:'拆分此条'}));
  const dialog = screen.getByRole('dialog',{name:'拆分条目'});
  expect(dialog).toHaveTextContent('设计系统');
  fireEvent.click(within(dialog).getByRole('button',{name:'确认拆分'}));
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1];
  expect(saved.sections.find(section=>section.kind==='projects')!.order).toBe(4);
  expect(saved.sections.find(section=>section.kind==='projects')!.items).toHaveLength(2);
});

it('marks user-edited text for later reparse merge', async () => {
  const entry = within(await openFirstProject(normalizeResumeDraft(draftWithProjects(1, false, ["block_1"]))));
  fireEvent.change(entry.getByLabelText('标题'),{target:{value:'用户修改'}});
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(()=>expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject().editedFields).toContain('title');
});

it("edits ordinary entry source text and limits it to 12000 characters", async () => {
  const entry = within(await openFirstProject(normalizeResumeDraft(draftWithSource({ sourceText: "既有原文" }))));
  const sourceText = entry.getByLabelText(/详情原文/);
  expect(sourceText).toHaveDisplayValue("既有原文");
  expect(entry.getByText("4/12000")).toBeInTheDocument();
  fireEvent.change(sourceText, { target: { value: "a".repeat(12005) } });
  expect(entry.getByText("12000/12000")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject().sourceText).toHaveLength(12000);
  expect(savedProject().editedFields).toContain("sourceText");
});

it("reports candidate reparse failure and keeps the current draft open", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: { ...normalizeResumeDraft(fixture), revision: 1 }, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.createCandidate).mockRejectedValue(new Error("暂时无法重新解析"));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const reparseButton = await screen.findByRole("button", { name: "重新解析原 PDF" });
  await waitFor(() => expect(reparseButton).toBeEnabled());
  fireEvent.click(reparseButton);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent(/原草稿会保持可用/);
  fireEvent.click(within(dialog).getByRole("button", { name: "开始解析" }));
  await waitFor(() => expect(resumeApi.createCandidate).toHaveBeenCalledWith("resume-1", 1, "fillEmpty", false));
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法重新解析");
  expect(screen.getByRole("heading", { name: "实习 / 工作经历" })).toBeInTheDocument();
});

it('reviews an isolated fill-empty candidate before applying it to the same resume',async()=>{
  const draft=normalizeResumeDraft(fixture);
  draft.revision=1;
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:'2026-12-09T00:00:00Z',cacheScope:'synthetic-scope'});
  vi.mocked(resumeApi.createCandidate).mockResolvedValue({taskId:'candidate-1',resumeId:'resume-1',status:'QUEUED',mode:'fillEmpty',baseRevision:1});
  vi.mocked(resumeApi.candidate).mockResolvedValue({taskId:'candidate-1',resumeId:'resume-1',status:'SUCCEEDED',mode:'fillEmpty',baseRevision:1,
    preview:[{kind:'projects',items:[{itemId:'new-project',title:'候选项目',details:'候选正文',facts:[]}]}]});
  vi.mocked(resumeApi.applyCandidate).mockResolvedValue({draft:{...draft,revision:2},revision:2});
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  const reparse=await screen.findByRole('button',{name:'重新解析原 PDF'});
  await waitFor(()=>expect(reparse).toBeEnabled());
  fireEvent.click(reparse);
  const modeDialog=screen.getByRole('dialog',{name:'重新解析原 PDF'});
  expect(within(modeDialog).getByRole('combobox',{name:'应用方式'})).toHaveValue('fillEmpty');
  fireEvent.click(within(modeDialog).getByRole('button',{name:'开始解析'}));
  expect(await screen.findByText('候选项目')).toBeInTheDocument();
  expect(screen.getByTitle('原 PDF 预览')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'审核后应用候选'}));
  fireEvent.click(within(screen.getByRole('dialog',{name:'应用重解析候选'})).getByRole('button',{name:'确认应用'}));
  await waitFor(()=>expect(resumeApi.applyCandidate).toHaveBeenCalledWith('resume-1','candidate-1',1));
  expect(sessionStorage.getItem('burp-reparse-candidate-resume-1')).toBeNull();
});

it("does not require the basic-info module switch when selected identity fields remain", async () => {
  const draft = structuredClone(fixture);
  draft.sections.find(section => section.kind === "basicInfo")!.visible = false;
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  await screen.findByRole("heading", { name: "基本信息" });
  expect(screen.queryByRole("checkbox", { name: "显示基本信息" })).not.toBeInTheDocument();
  expect(screen.getByText(/姓名用于作品集首屏/)).toBeInTheDocument();
  expect(screen.queryByText(/请在基本信息中填写姓名，以及邮箱或电话，再继续。/)).not.toBeInTheDocument();
});

it("requires name and a filled contact only when continuing to style", async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections[0].visible = false;
  draft.sections[0].items[0].facts.forEach(fact => { fact.included = false; });
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: "" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const confirm = await screen.findByRole("button", { name: "确认并选择风格 →" });
  const message = /请在基本信息中填写姓名，以及邮箱或电话/;
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(screen.getByText(message)).toBeVisible();
  fireEvent.click(confirm);
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(message);
  expect(resumeApi.save).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "合成作者" } });
  expect(screen.getByText(message)).toBeVisible();
  fireEvent.change(screen.getByLabelText("电话"), { target: { value: "13900000000" } });
  expect(screen.queryByText(message)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const phoneOnly = projectConfirmedResumeV3(vi.mocked(resumeApi.save).mock.calls.at(-1)![1]);
  expect(phoneOnly.profile.email).toBe("");
  expect(JSON.stringify(phoneOnly)).toContain("13900000000");
  fireEvent.change(screen.getByLabelText("邮箱"), { target: { value: "both@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => {
    const both = projectConfirmedResumeV3(vi.mocked(resumeApi.save).mock.calls.at(-1)![1]);
    expect(both.profile.email).toBe("both@example.test");
    expect(JSON.stringify(both)).toContain("13900000000");
  });
});

it("shows all ten modules, a private PDF preview, and saves manual additions", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, draft) => ({ draft: { ...draft, revision: 2 },
    revision: 2, expiresAt: "2026-12-09T00:00:00Z" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  expect(await screen.findByRole("heading", { name: "实习 / 工作经历" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "校园经历" })).toBeInTheDocument();
  // 十个模块标题；左栏清单已没有「确认进度」头，原 PDF 面板也没有标题
  expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(10);
  expect(screen.getAllByRole("img", { name: "BuildURProfile" })).toHaveLength(2);
  expect(screen.getByTitle("原 PDF 预览")).toHaveAttribute("src", "/api/resumes/resume-1/source");
  // 模块默认折叠，先通过左栏清单展开「其他内容」再添加
  fireEvent.click(checklist().getByRole("button", { name: /其他内容/ }));
  fireEvent.click(screen.getByRole("button", { name: "添加其他内容" }));
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const saved = vi.mocked(resumeApi.save).mock.calls[0][1];
  expect(saved.sections.find((section) => section.kind === "other")?.items.some((item) => item.origin === "user"))
    .toBe(true);
});

it("marks checklist modules by extracted content and drops the review progress", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(1, true) as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  await screen.findByRole("heading", { name: "实习 / 工作经历" });
  // 进度环、「待确认」计数与「模块已核对」摘要一并移除：用户本来就会逐个模块核对，不再有强制核对步骤
  expect(screen.queryByRole("img", { name: /确认进度/ })).toBeNull();
  expect(screen.queryByText(/待确认|模块已核对|确认进度/)).toBeNull();
  // 绿勾 = 识别到了内容；灰圈 = 空板块。低置信度（needsReview）不改变标记
  expect(within(checklist().getByRole("button", { name: /^✓ 项目经历$/ })).getByText("✓"))
    .toHaveAttribute("data-filled", "true");
  const emptyMark = checklist().getByRole("button", { name: "求职意向" }).querySelector(".proof-checklist-mark")!;
  expect(emptyMark).not.toHaveAttribute("data-filled");
  expect(emptyMark).toHaveTextContent("");
  // 模块默认折叠，点清单项照常展开
  expect(screen.queryByRole("button", { name: "添加项目经历" })).not.toBeInTheDocument();
  fireEvent.click(checklist().getByRole("button", { name: /^✓ 项目经历$/ }));
  expect(screen.getByRole("button", { name: "添加项目经历" })).toBeInTheDocument();
  expect(screen.getByText(/AI 识别置信度较低/)).toBeInTheDocument();
  view.unmount();
});

it("reorders and deletes entries behind a confirmation dialog", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(2) as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, draft) => ({ draft: { ...draft, revision: 2 },
    revision: 2, expiresAt: "2026-12-09T00:00:00Z" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  expect(await screen.findByRole("heading", { name: "实习 / 工作经历" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^✓ 项目经历$/ }));
  const projectsSection = screen.getByRole("heading", { name: "项目经历" }).closest("section")!;
  const articles = within(projectsSection).getAllByRole("article");
  expect(articles).toHaveLength(2);
  fireEvent.click(within(articles[0]).getByRole("button", { name: "下移" }));
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const projects = vi.mocked(resumeApi.save).mock.calls[0][1].sections
    .find((section) => section.kind === "projects")!;
  expect(projects.items.map((item) => item.itemId)).toEqual(["proj-2", "proj-1"]);
  // 删除条目需要二次确认，取消不生效，确认后才移除
  const projectArticles = () => within(projectsSection).getAllByRole("article");
  fireEvent.click(within(projectArticles()[1]).getByRole("button", { name: "删除条目" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent(/不可撤销/);
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(projectArticles()).toHaveLength(2);
  fireEvent.click(within(projectArticles()[1]).getByRole("button", { name: "删除条目" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认删除" }));
  expect(projectArticles()).toHaveLength(1);
});

it("uses compact summaries for hidden modules and expands them on request", async () => {
  const draft = draftWithSource({ supplements: { text: "保留这段", links: [], images: [] } });
  draft.sections.find(section => section.kind === "awards")!.visible = false;
  draft.sections.find(section => section.kind === "projects")!.visible = false;
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, saved) => ({ draft: saved, revision: 2, expiresAt: "" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const awards = within((await screen.findByRole("heading", { name: "荣誉奖项" })).closest("section")!);
  const projects = within(screen.getByRole("heading", { name: "项目经历" }).closest("section")!);
  expect(awards.getByText("该栏解析为空，已隐藏。可手动添加内容。")).toBeVisible();
  expect(projects.getByText("该栏目已隐藏，可选择在最终页面中展示。")).toBeVisible();
  expect(projects.getByText("解析到 1 条内容")).toBeVisible();
  const marker = projects.getByText("▶");
  expect(marker).toHaveAttribute("aria-hidden", "true");
  fireEvent.click(marker);
  expect(projects.queryByRole("button", { name: "展开项目经历" })).toBeNull();
  expect(projects.queryByRole("article")).toBeNull();
  const directory = screen.getByRole("navigation", { name: "模块核对清单" });
  expect(directory.previousElementSibling).toHaveTextContent("拖动可调整顺序");
  expect(directory.previousElementSibling).toHaveTextContent("点按可定位栏目");
  fireEvent.click(checklist().getByRole("button", { name: /荣誉奖项/ }));
  expect(awards.queryByRole("button", { name: "添加荣誉奖项" })).toBeNull();
  expect(screen.getByRole("button", { name: "收起基本信息" })).toBeVisible();
  fireEvent.click(awards.getByRole("button", { name: "展示模块" }));
  expect(awards.getByText("未识别到内容，可手动添加。")).toBeVisible();
  expect(awards.getByRole("button", { name: "添加荣誉奖项" })).toBeVisible();
  const showProjects = projects.getByRole("button", { name: "展示模块" });
  showProjects.focus();
  fireEvent.click(showProjects);
  expect(awards.queryByRole("button", { name: "隐藏模块" })).toBeNull();
  expect(projects.getByRole("button", { name: "隐藏模块" })).toHaveFocus();
  expect(projects.getByRole("article")).toBeVisible();
  expect(projects.getByText("1 条 AI 建议")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(vi.mocked(resumeApi.save).mock.calls.at(-1)![1].sections.find(section => section.kind === "projects"))
    .toMatchObject({ visible: true, items: [{ supplements: { text: "保留这段" }, sourceText: SOURCE }] });
});

it("inserts a dragged directory item and saves the matching card order", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(1) as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, draft) => ({ draft, revision: 2, expiresAt: "" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const projects = await screen.findByRole("button", { name: /^✓ 项目经历$/ });
  fireEvent.click(projects);
  const target = checklist().getByRole("button", { name: "求职意向" });
  const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
  fireEvent.dragStart(projects, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  expect(target).toHaveAttribute("data-drop-target");
  fireEvent.drop(target, { dataTransfer });
  const firstFour = ["基本信息", "项目经历", "求职意向", "自我评价"];
  expect(checklist().getAllByRole("button").slice(0, 4).map(button => button.textContent?.replace("✓", "").trim()))
    .toEqual(firstFour);
  expect(screen.getAllByRole("heading", { level: 2 }).slice(0, 4).map(heading => heading.getAttribute("aria-label")))
    .toEqual(firstFour);
  expect(projects).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("button", { name: "收起项目经历" })).toBeVisible();
  fireEvent.dragStart(projects, { dataTransfer });
  fireEvent.dragEnd(projects, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(vi.mocked(resumeApi.save).mock.calls.at(-1)![1].sections.slice(0, 4).map(section => [section.kind, section.order]))
    .toEqual([["basicInfo", 0], ["projects", 1], ["jobIntent", 2], ["selfEvaluation", 3]]);
});

it("points to the show action when hidden content has an invalid link", async () => {
  const draft = draftWithSource({ supplements: { text: "", links: [{ url: "https://example.test" }], images: [] } });
  const entry = await openFirstProject(draft);
  const card = within(entry.closest(".proof-module-card") as HTMLElement);
  toggleSupplements(entry);
  fireEvent.change(within(entry).getByDisplayValue("https://example.test"), { target: { value: "invalid URL" } });
  fireEvent.click(card.getByRole("button", { name: "隐藏模块" }));
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  expect(screen.getByText("「项目经历」有无效链接。请点击「展示模块」，修正后再保存。")).toBeVisible();
  expect(card.queryByRole("article")).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "展示模块" }));
  expect(card.getByDisplayValue("invalid URL")).toBeVisible();
});

it("drops the per-entry source excerpt while still loading the source blocks", async () => {
  const draft = structuredClone(fixture);
  const basicItem = draft.sections.find((section) => section.kind === "basicInfo")!.items[0];
  basicItem.sourceBlockIds = ["block_1", "block_1b"];
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  // 来源块由测试决定何时返回：确定它已经进入页面后才断言，避免请求未返回时的假绿
  let resolveBlocks!: () => void;
  vi.mocked(resumeApi.blocks).mockReturnValue(new Promise((resolve) => {
    resolveBlocks = () => resolve({ blocks: [
      { blockId: "block_1", page: 1, readingOrder: 0, text: "张三 前端工程师" },
      { blockId: "block_1b", page: 1, readingOrder: 1, text: "zhang@example.com" }
    ] });
  }) as never);
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const basicSection = (await screen.findByRole("heading", { name: "基本信息" })).closest("section")!;
  await act(async () => { resolveBlocks(); });
  // 来源块仍会拉取（作品集成果的 PDF 来源核对要用），但条目卡片不再逐条显示原文摘录
  expect(vi.mocked(resumeApi.blocks)).toHaveBeenCalledWith("resume-1");
  expect(within(basicSection).queryByText(/原文对照/)).toBeNull();
  expect(within(basicSection).queryByText(/张三 前端工程师/)).toBeNull();
  expect(within(basicSection).queryByText(/zhang@example.com/)).toBeNull();
  expect(within(basicSection).queryByText(/PDF 第/)).toBeNull();
});

it("keeps editing usable when the source excerpt request fails", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.blocks).mockRejectedValue(new Error("网络异常"));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const basicSection = (await screen.findByRole("heading", { name: "基本信息" })).closest("section")!;
  await waitFor(() => expect(vi.mocked(resumeApi.blocks)).toHaveBeenCalled());
  const name = within(basicSection).getByRole("textbox", { name: "姓名" });
  fireEvent.change(name, { target: { value: "合成作者" } });
  expect(name).toHaveValue("合成作者");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it('confirms highlights against their PDF evidence and asks again after a manual edit', async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections.find(section => section.kind === 'campusExperience')!.items = [{
    ...draft.sections[0].items[0], itemId: 'campus-1', facts: [], title: '运营社团账号', details: '粉丝增长25%',
    sourceText: '实现粉丝增长 25%',
    sourceBlockIds: ['campus-intro', 'campus-metric'],
    presentationHighlights: [{ id: 'metric-1', type: 'campus-metric', label: '粉丝增长', value: '25', unit: '%',
      selected: false, origin: 'source', sourceBlockId: 'campus-metric' }],
  }];
  vi.mocked(resumeApi.blocks).mockResolvedValue({ blocks: [
    { blockId: 'campus-intro', page: 1, readingOrder: 0, text: '负责社团账号日常运营' },
    { blockId: 'campus-metric', page: 2, readingOrder: 1, text: '实现粉丝增长 25%' },
  ] });
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: '2099-01-01T00:00:00Z' });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: '2099-01-01T00:00:00Z' }));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  await screen.findByRole('heading', { name: '基本信息' });
  expect(screen.queryByText('作品集成果')).not.toBeInTheDocument();
  fireEvent.click(checklist().getByRole('button', { name: /校园经历/ }));
  const entry = within(screen.getByRole('article', { name: '校园经历条目 1' }));
  fireEvent.click(entry.getByText('作品集成果'));
  const row = within(entry.getByRole('group', { name: '成果 1' }));
  expect(row.getByText('实现粉丝增长 25%')).toBeVisible();
  expect(row.queryByText('负责社团账号日常运营')).toBeNull();
  const show = row.getByRole('checkbox', { name: '突出展示' });
  expect(show).toBeChecked();
  fireEvent.click(show);
  expect(show).not.toBeChecked();
  fireEvent.click(show);
  expect(row.getByLabelText('预览')).toHaveTextContent('25%');
  fireEvent.change(entry.getByLabelText('呈现内容（可编辑）'), { target: { value: '粉丝增长30%' } });
  expect(row.getByText(/与条目中的数值冲突/)).toBeVisible();
  expect(row.getByLabelText('预览')).not.toHaveTextContent('25%');
  fireEvent.change(row.getByLabelText('数值'), { target: { value: '30' } });
  expect(show).not.toBeChecked();
  expect(row.queryByText('实现粉丝增长 25%')).toBeNull();
  fireEvent.click(show);
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1].sections
    .find(section => section.kind === 'campusExperience')!.items[0];
  expect(saved.editedFields).toContain('presentationHighlights');
  expect(saved.presentationHighlights).toEqual([{ id: 'metric-1', type: 'campus-metric', label: '粉丝增长',
    value: '30', unit: '%', selected: true, origin: 'user' }]);
});

it.each(['legacy', 'empty', 'selected'] as const)('omits the awards outcome box for %s data while preserving editable content', async (state) => {
  const draft = normalizeResumeDraft(fixture);
  const awards = draft.sections.find(section => section.kind === 'awards')!;
  const highlights = [{ id: 'total-1', type: 'award-total' as const, label: '获奖总数', value: '20', unit: '项',
    selected: true, origin: 'user' as const }];
  awards.items = [{ ...draft.sections[0].items[0], itemId: 'awards-1', facts: [], title: '竞赛成绩', details: '共获奖项20项',
    ...(state === 'legacy' ? {} : { presentationHighlights: state === 'empty' ? [] : highlights }) }];
  vi.mocked(resumeApi.read).mockResolvedValue({draft, revision: 1, expiresAt: '2099-01-01T00:00:00Z'});
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: '2099-01-01T00:00:00Z' }));
  render(<StrictMode><ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/></StrictMode>);
  await screen.findByRole('heading', { name: '基本信息' });
  fireEvent.click(checklist().getByRole('button', { name: /荣誉奖项/ }));
  const article = screen.getByRole('article', { name: '荣誉奖项条目 1' });
  const entry = within(article);
  expect(entry.queryByRole('button', { name: '作品集成果' })).not.toBeInTheDocument();
  expect(entry.queryByText('移动到其他模块后，请按新模块重新核对成果。')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '隐藏模块' })).toBeVisible();
  fireEvent.change(entry.getByLabelText('呈现内容（可编辑）'), { target: { value: '竞赛获奖，共获奖项20项' } });
  toggleSupplements(article);
  fireEvent.change(entry.getByRole('textbox', { name: /文字补充/ }), { target: { value: '奖项说明' } });
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1].sections.find(section => section.kind === 'awards')!;
  expect(saved.visible).toBe(true);
  expect(saved.items[0].details).toBe('竞赛获奖，共获奖项20项');
  expect(saved.items[0].supplements?.text).toBe('奖项说明');
  expect(saved.items[0].presentationHighlights).toEqual(state === 'legacy' ? undefined : state === 'empty' ? [] : highlights);
});

it('restores previously unsaved highlight selections from a browser draft', async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.revision = 1;
  draft.sections.find(section => section.kind === 'campusExperience')!.items = [{
    ...draft.sections[0].items[0], itemId: 'campus-1', facts: [], title: '校园活动', details: '服务人数20人',
    presentationHighlights: [{ id: 'total-1', type: 'campus-metric', label: '服务人数', value: '20', unit: '人',
      selected: false, origin: 'user' }],
  }];
  const edited = structuredClone(draft);
  edited.sections.find(section => section.kind === 'campusExperience')!.items[0].presentationHighlights![0].selected = true;
  const expiresAt = '2099-01-01T00:00:00Z';
  const delta = localDraft.makeLocalDelta(draft, edited, 'scope-a', 'resume-1', expiresAt);
  const readCache = vi.spyOn(localDraft, 'getLocalDelta').mockResolvedValueOnce(delta);
  try {
    vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt, cacheScope: 'scope-a' });
    render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
    fireEvent.click(await screen.findByRole('button', { name: '恢复本机修改' }));
    fireEvent.click(checklist().getByRole('button', { name: /校园经历/ }));
    fireEvent.click(screen.getByRole('button', { name: '作品集成果' }));
    expect(screen.getByRole('checkbox', { name: '突出展示' })).toBeChecked();
    expect(screen.getByLabelText('预览')).toHaveTextContent('20人');
  } finally {
    readCache.mockRestore();
  }
});

it('points moved award highlights to award text instead of the removed highlight editor', async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections.find(section => section.kind === 'awards')!.items = [{
    ...draft.sections[0].items[0], itemId: 'awards-1', facts: [], title: '竞赛成绩', details: '共获奖项20项',
    presentationHighlights: [{ id: 'total-1', type: 'award-total', label: '获奖总数', value: '20', unit: '项',
      selected: true, origin: 'user' }],
  }];
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: '2099-01-01T00:00:00Z' });
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  await screen.findByRole('heading', { name: '基本信息' });
  fireEvent.click(checklist().getByRole('button', { name: /荣誉奖项/ }));
  moveTo('荣誉奖项', '实习 / 工作经历');
  fireEvent.click(checklist().getByRole('button', { name: /实习 \/ 工作经历/ }));
  fireEvent.click(screen.getByRole('button', { name: '作品集成果' }));
  expect(screen.getByText('奖项成果请在荣誉奖项条目的正文中填写。')).toBeVisible();
  expect(screen.queryByText('移至荣誉奖项后可编辑和勾选。')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '移除成果' })).toBeEnabled();
});

it('keeps moved highlights unchecked and read-only until they return to a compatible module', async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections.find(section => section.kind === 'campusExperience')!.items = [{
    ...draft.sections[0].items[0], itemId: 'campus-1', facts: [], title: '志愿活动', details: '服务人数25人',
    presentationHighlights: [{ id: 'metric-1', type: 'campus-metric', label: '服务人数', value: '25', unit: '人',
      origin: 'user', selected: true }],
  }];
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: '2099-01-01T00:00:00Z' });
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  await screen.findByRole('heading', { name: '基本信息' });
  fireEvent.click(checklist().getByRole('button', { name: /校园经历/ }));
  moveTo("校园经历", "实习 / 工作经历");
  fireEvent.click(checklist().getByRole('button', { name: /实习 \/ 工作经历/ }));
  fireEvent.click(screen.getByRole('button', { name: '作品集成果' }));
  expect(within(screen.getByRole('group', { name: /待核对/ })).getByText('服务人数 25人')).toBeVisible();
  expect(screen.queryByRole('checkbox', { name: '突出展示' })).toBeNull();
  moveTo("实习 / 工作经历", "校园经历");
  fireEvent.click(checklist().getByRole('button', { name: /校园经历/ }));
  fireEvent.click(screen.getByRole('button', { name: '作品集成果' }));
  expect(screen.getByRole('checkbox', { name: '突出展示' })).not.toBeChecked();
  expect(screen.getByLabelText('数值')).toHaveValue('25');
});

it("keeps ordinary text, links and images through supplement disclosure changes", async () => {
  const article = await openFirstProject(normalizeResumeDraft(draftWithProjects(1, false, ["block_1"])));
  const entry = within(article);
  const details = article.querySelector("details.proof-supplement-disclosure")!;
  expect(details).not.toHaveAttribute("open");
  toggleSupplements(article);
  expect(details).toHaveAttribute("open");
  fireEvent.change(entry.getByRole("textbox", { name: /文字补充/ }), { target: { value: "主导开源项目" } });
  expect(entry.getByText("6/500")).toBeVisible();
  fireEvent.click(entry.getByRole("button", { name: "添加链接" }));
  fireEvent.change(entry.getByLabelText("相关链接 1"), { target: { value: "https://example.test/project" } });
  vi.mocked(resumeApi.uploadImage).mockResolvedValue({ imageId: "img_1" });
  fireEvent.change(entry.getByLabelText("上传图片"),
    { target: { files: [new File([new Uint8Array([1])], "shot.png", { type: "image/png" })] } });
  expect(await entry.findByRole("img", { name: /补充图片/ })).toHaveAttribute("src", "/api/resumes/resume-1/images/img_1");
  toggleSupplements(article);
  expect(details).not.toHaveAttribute("open");
  toggleSupplements(article);
  expect(entry.getByLabelText("相关链接 1")).toHaveValue("https://example.test/project");
  expect(entry.getByRole("textbox", { name: /文字补充/ })).toHaveValue("主导开源项目");
  expect(entry.getByRole("img", { name: /补充图片/ })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.at(-1)?.[1].sections[5].items[0].supplements).toMatchObject({
    text: "主导开源项目", links: [{ url: "https://example.test/project" }], images: [{ imageId: "img_1", caption: "" }]
  }));
});

it("keeps the draft in place and offers retry when saving fails", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.save)
    .mockRejectedValueOnce(new Error("网络异常"))
    .mockImplementationOnce(async (_id, draft) => ({ draft: { ...draft, revision: 2 },
      revision: 2, expiresAt: "2026-12-09T00:00:00Z" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  await screen.findByRole("heading", { name: "基本信息" });
  fireEvent.change(screen.getByRole('textbox',{name:'姓名'}),{target:{value:'待保存的姓名'}});
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(/保存失败/);
  expect(dialog).toHaveTextContent(/改动会保留在页面上/);
  fireEvent.click(within(dialog).getByRole("button", { name: "重试保存" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save)).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("status")).toHaveTextContent(/已保存/);
});

it('automatically saves a changed entry after the debounce window',async()=>{
  vi.mocked(resumeApi.read).mockResolvedValue({draft:fixture as never,revision:1,expiresAt:'2026-12-09T00:00:00Z'});
  vi.mocked(resumeApi.save).mockImplementation(async(_id,draft)=>({draft:{...draft,revision:draft.revision+1},revision:draft.revision+1,expiresAt:'2026-12-09T00:00:00Z'}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  await screen.findByRole('heading',{name:'基本信息'});
  fireEvent.change(screen.getByRole('textbox',{name:'姓名'}),{target:{value:'自动保存的姓名'}});
  await waitFor(()=>expect(vi.mocked(resumeApi.save)).toHaveBeenCalledTimes(1),{timeout:2000});
  expect(vi.mocked(resumeApi.save).mock.calls[0][1].sections[0].items[0].facts.find(fact => fact.key === 'name')?.value).toBe('自动保存的姓名');
  expect(screen.getByRole('status')).toHaveTextContent(/草稿已于 \d{2}:\d{2} 自动保存/);
});

it('continues to style without an explicit review and keeps the low-confidence signal', async () => {
  // Agent 条目要引用来源块才过得了确认时的投影校验；改过的草稿须是 v2 形状（服务端落盘的都是 v2）
  const entry = await openFirstProject(normalizeResumeDraft(draftWithProjects(1,true,['block-1'])));
  expect(screen.queryByRole('button',{name:'✓ 已核对'})).toBeNull();
  expect(within(entry).getByText(/AI 识别置信度较低/)).toBeInTheDocument();
  const confirm=screen.getByRole('button',{name:'确认并选择风格 →'});
  await waitFor(()=>expect(confirm).toBeEnabled());
  // 草稿无改动时 flush 不发请求，所以先改标题再确认
  fireEvent.change(within(entry).getByLabelText('标题'),{target:{value:'低置信度项目'}});
  fireEvent.click(confirm);
  // 没有「已核对」步骤：低置信度条目不拦确认，也不弹「请先完成待核对条目」
  await expectNavigation(async () => {
    await waitFor(()=>expect(resumeApi.save).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('请先完成待核对条目。')).toBeNull();
  });
  // needsReview 与置信度原样留在草稿里：它只是 Agent 的置信度信号，不再要求用户清除
  expect(savedProject()).toMatchObject({title:'低置信度项目',needsReview:true,confidence:0.42});
  expect(screen.getByTitle('原 PDF 预览')).toBeInTheDocument();
});
it("normalizes empty links and opens a collapsed supplement with an invalid link", async () => {
  const article = await openFirstProject(normalizeResumeDraft(draftWithProjects(1, false, ["block_1"])));
  const entry = within(article);
  toggleSupplements(article);
  fireEvent.click(entry.getByRole("button", { name: "添加链接" }));
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.at(-1)?.[1].sections[5].items[0].supplements?.links).toEqual([]));
  const before = vi.mocked(resumeApi.save).mock.calls.length;
  const name = entry.queryByLabelText("链接名称 1");
  if (!name) fireEvent.click(entry.getByRole("button", { name: "添加链接" }));
  fireEvent.change(entry.getByLabelText("链接名称 1"), { target: { value: "作品" } });
  toggleSupplements(article);
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  expect(resumeApi.save).toHaveBeenCalledTimes(before);
  expect(await screen.findByRole("alert")).toHaveTextContent(/HTTP/);
  expect(article.querySelector("details.proof-supplement-disclosure")).toHaveAttribute("open");
  expect(entry.getByLabelText("相关链接 1")).toHaveFocus();
});

it.each([
  ['jobIntent', '求职意向'], ['selfEvaluation', '自我评价'],
  ['education', '教育背景'], ['workExperience', '实习 / 工作经历'], ['projects', '项目经历'],
  ['awards', '荣誉奖项'], ['campusExperience', '校园经历'], ['skills', '专业技能'], ['other', '其他内容']
])('keeps an unfinished link editable across autosaves in %s', async (kind, label) => {
  const draft = normalizeResumeDraft(fixture);
  const section = draft.sections.find(section => section.kind === kind)!;
  section.items = [{ ...structuredClone(draft.sections[0].items[0]), itemId: `link-${kind}` }];
  // Legacy entries may not have supplements until the first click.
  delete section.items[0].supplements;
  vi.mocked(resumeApi.read).mockResolvedValue({draft, revision:1, expiresAt:''});
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({
    draft: {...next, revision:next.revision + 1}, revision:next.revision + 1, expiresAt:''
  }));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  await screen.findByRole('heading', {name:'基本信息'});
  fireEvent.click(checklist().getByRole('button', {name:new RegExp(label)}));
  const article = screen.getByRole('article', {name:`${label}条目 1`});
  const entry = within(article);
  toggleSupplements(article);
  vi.useFakeTimers();
  try {
    fireEvent.click(entry.getByRole('button', {name:'添加链接'}));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(entry.getByLabelText('相关链接 1')).toHaveValue('');
    expect(within(entry.getByRole('region', { name: '相关链接' })).getByText('1/5')).toBeInTheDocument();
    // Saving another field must not discard the link the author is about to fill.
    fireEvent.change(entry.getByRole("textbox", { name: /文字补充/ }), {target:{value:'待补充项目链接'}});
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(entry.getByLabelText('相关链接 1')).toHaveValue('');
    fireEvent.change(entry.getByLabelText('链接名称 1'), {target:{value:'项目地址'}});
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(entry.getByLabelText('链接名称 1')).toHaveValue('项目地址');
    fireEvent.change(entry.getByLabelText('相关链接 1'), {target:{value:'https://example.test/project'}});
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(entry.getByLabelText('相关链接 1')).toHaveValue('https://example.test/project');
    expect(screen.getByRole('status')).toHaveTextContent(/已.*保存/);
    const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1];
    expect(saved.sections.find(section => section.kind === kind)!.items[0].supplements).toMatchObject({
      text:'待补充项目链接', links:[{label:'项目地址', url:'https://example.test/project'}]
    });
  } finally { vi.useRealTimers(); }
});

it('hides a module with low-confidence items directly, without a confirmation dialog', async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({draft:draftWithProjects(1,true) as never,revision:1,expiresAt:''});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,draft)=>({draft,revision:1,expiresAt:''}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const card = within(screen.getByRole("heading", { name: "项目经历" }).closest("section")!);
  const hide = card.getByRole("button", { name: "隐藏模块" });
  hide.focus();
  fireEvent.click(hide);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(card.getByRole("button", { name: "展示模块" })).toHaveFocus();
  expect(card.queryByRole("article")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(vi.mocked(resumeApi.save).mock.calls[0][1].sections[5])
    .toMatchObject({ visible: false, items: [{ itemId: "proj-1", needsReview: true }] });
});


it.each(['delete', 'move'])('handles a delayed upload after its entry is %s', async mode => {
  vi.mocked(resumeApi.read).mockResolvedValue({draft:draftWithProjects(1) as never,revision:1,expiresAt:''});
  let finishUpload!: (value:{imageId:string})=>void;
  vi.mocked(resumeApi.uploadImage).mockImplementation(()=>new Promise(resolve=>{finishUpload=resolve;}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  fireEvent.click(await screen.findByRole('button',{name:/^✓ 项目经历$/}));
  toggleSupplements(screen.getByRole('article', {name:'项目经历条目 1'}));
  fireEvent.change(screen.getByLabelText('上传图片'),{target:{files:[new File(['synthetic'],'test.png',{type:'image/png'})]}});
  await waitFor(()=>expect(resumeApi.uploadImage).toHaveBeenCalled());
  if(mode==='delete') {
    fireEvent.click(screen.getByRole('button',{name:'删除条目'}));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'确认删除'}));
  } else moveTo('项目经历', '校园经历');
  await act(async()=>{finishUpload({imageId:'late_image'});});
  if(mode==='delete') await waitFor(()=>expect(resumeApi.deleteImage).toHaveBeenCalledWith('resume-1','late_image'));
  else {
    fireEvent.click(checklist().getByRole('button',{name:/校园经历/}));
    toggleSupplements(screen.getByRole('article', {name:'校园经历条目 1'}));
    expect(await screen.findByRole('img',{name:'补充图片 1'})).toHaveAttribute('src','/api/resumes/resume-1/images/late_image');
    expect(resumeApi.deleteImage).not.toHaveBeenCalled();
  }
});


it('shows only the PDF source in the right column, without the gallery', async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1, expiresAt: '' });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const panel = await screen.findByRole("complementary", { name: "原 PDF 预览" });
  expect(within(panel).getByTitle("原 PDF 预览")).toHaveAttribute("src", "/api/resumes/resume-1/source");
  // 作品图库已下线：右栏不再有页签栏，也不再为「未保存图片」发请求
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByText(/作品图库|未保存图片/)).toBeNull();
  expect(resumeApi.pendingImages).not.toHaveBeenCalled();
});

it('releases the uploaded file on the server when an entry image is removed', async () => {
  const draft = normalizeResumeDraft(draftWithProjects(1, false, ["block_1"]));
  draft.sections[5].items[0].supplements = { text: "", links: [], images: [{ imageId: "recover1", caption: "" }] };
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: '' });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 1, expiresAt: '' }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  toggleSupplements(screen.getByRole("article", { name: "项目经历条目 1" }));
  expect(await screen.findByRole('img', { name: '补充图片 1' })).toHaveAttribute('src', '/api/resumes/resume-1/images/recover1');
  fireEvent.click(screen.getByRole('button', { name: '移除图片' }));
  await waitFor(() => expect(resumeApi.deleteImage).toHaveBeenCalledWith('resume-1', 'recover1'));
  await waitFor(() => expect(document.querySelector('img[src$="recover1"]')).toBeNull());
  // 引用同时从草稿里移除并立即保存
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.some(([, saved]) =>
    (saved.sections[5].items[0].supplements?.images ?? []).length === 0)).toBe(true));
});

it('shows an unchanged save result without version history', async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1, expiresAt: '' });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: 'resume-1' })} />);
  const save = screen.getByRole('button', {name:'保存草稿'});
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  // 反馈文案与模块进度拼在同一条摘要里，用正则匹配
  expect(await screen.findByText(/草稿已保存，无待保存修改。/)).toBeInTheDocument();
  expect(resumeApi.save).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', {name:'版本历史'})).not.toBeInTheDocument();
  expect(resumeApi.versions).not.toHaveBeenCalled();
});

it("keeps the PDF panel on the whole document without per-entry jumping", async () => {
  const draft = draftWithProjects(1, false, ["block-1"]);
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  // 来源块返回后条目里也不会出现跳页入口，所以确定它已进入页面再断言
  let resolveBlocks!: () => void;
  vi.mocked(resumeApi.blocks).mockReturnValue(new Promise((resolve) => {
    resolveBlocks = () => resolve({ blocks: [{ blockId: "block-1", page: 3, readingOrder: 1, text: "Urban Commute Service" }] });
  }) as never);
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const article = within(screen.getByRole("heading", { name: "项目经历" }).closest("section")!).getByRole("article");
  await act(async () => { resolveBlocks(); });
  expect(within(article).queryByRole("button", { name: /原文对照/ })).toBeNull();
  expect(within(article).queryByText("Urban Commute Service")).toBeNull();
  expect(article).not.toHaveAttribute("data-active");
  expect(screen.getByTitle("原 PDF 预览")).toHaveAttribute("src", "/api/resumes/resume-1/source");
  view.unmount();
});

it("summarises autosave time in the sticky confirm bar", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(1, true) as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, draft) => ({ draft: { ...draft, revision: 2 }, revision: 2, expiresAt: "" }));
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const bar = (await screen.findByRole("button", { name: "确认并选择风格 →" })).closest<HTMLElement>(".proof-actions")!;
  expect(bar).toHaveClass("proof-confirm-actions");
  // 底部栏在骨架态就已渲染（按钮 disabled），等草稿加载后摘要才出现
  expect(await within(bar).findByText(/草稿已保存/)).toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "姓名" }), { target: { value: "自动保存的姓名" } });
  await waitFor(() => expect(vi.mocked(resumeApi.save)).toHaveBeenCalledTimes(1));
  await within(bar).findByText(/草稿已于 \d{2}:\d{2} 自动保存/);
  // 摘要只报保存状态：低置信度模块不再计入「待确认 / 已核对」
  expect(within(bar).queryByText(/待确认|已核对/)).toBeNull();
  view.unmount();
});

it("shows a three-column skeleton while reading and retries a failed read", async () => {
  let failFirst = true;
  vi.mocked(resumeApi.read).mockImplementation(async () => {
    if (failFirst) { failFirst = false; throw new Error("网络抖动"); }
    return { draft: normalizeResumeDraft(fixture), revision: 1, expiresAt: "" };
  });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const skeleton = screen.getByLabelText("正在读取草稿");
  expect(skeleton).toHaveAttribute("aria-busy", "true");
  // aria-busy 单独不会进无障碍树：补 role=status 让读屏器把它当作「正在加载」的活区域播报
  expect(skeleton).toHaveAttribute("role", "status");
  expect(within(skeleton).queryByRole("heading")).not.toBeInTheDocument();
  expect(within(skeleton).queryByRole("button")).not.toBeInTheDocument();
  // 读取失败后不只有「返回上传」，还能原地重试
  fireEvent.click(await screen.findByRole("button", { name: "重试" }));
  expect(await screen.findByRole("heading", { name: "实习 / 工作经历" })).toBeInTheDocument();
  expect(screen.queryByLabelText("正在读取草稿")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  view.unmount();
});

it("counts every extracted item in the module badge and drops entry review badges", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(2, true) as never, revision: 1, expiresAt: "" });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const section = screen.getByRole("heading", { name: "项目经历" }).closest("section")!;
  // 徽标只报已识别条数，低置信度条目照常计入：不再有「待确认 N 条」和橙色虚线外框
  expect(within(section).getByText("已识别 2 条")).toHaveAttribute("data-state", "count");
  expect(section).not.toHaveAttribute("data-pending");
  const [first, second] = within(section).getAllByRole("article");
  expect(section.querySelector(".proof-entry-badge")).toBeNull();
  expect(screen.queryByRole("button", { name: "✓ 已核对" })).toBeNull();
  // 条目不再分「待确认 / 已核对 / 已识别」三态；低置信度警示保留，只落在第一条上
  expect(first).not.toHaveAttribute("data-state");
  expect(within(first).getByText(/AI 识别置信度较低/)).toBeInTheDocument();
  expect(within(second).queryByText(/置信度较低|请核对/)).toBeNull();
  view.unmount();
});

// editor.html .entry：「删除条目」是红字下划线链接，紧跟条目头，不挤在条目头里
it("underlines the delete action in the entry head", async () => {
  const draft = draftWithProjects(1, false, ["block-1"]);
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  // 来源块返回后条目里也不再插入原文对照块，所以确定它已进入页面再断言
  let resolveBlocks!: () => void;
  vi.mocked(resumeApi.blocks).mockReturnValue(new Promise((resolve) => {
    resolveBlocks = () => resolve({ blocks: [{ blockId: "block-1", page: 1, readingOrder: 1, text: "Urban Commute Service" }] });
  }) as never);
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const entry = screen.getByRole("article", { name: "项目经历条目 1" });
  await act(async () => { resolveBlocks(); });
  const remove = within(entry).getByRole("button", { name: "删除条目" });
  expect(remove).toHaveClass("proof-danger-link");
  // 删除与移动处于条目头，排在标题输入之前。
  const head = within(entry).getByText("条目 1").closest<HTMLElement>(".proof-entry-top")!;
  const title = within(entry).getByLabelText("标题");
  const following = Node.DOCUMENT_POSITION_FOLLOWING;
  expect(head).toContainElement(remove);
  expect(remove.compareDocumentPosition(title) & following).toBeTruthy();
  expect(entry.querySelector(":scope > .proof-entry-source")).toBeNull();
  view.unmount();
});

it("keeps entry move controls and switches the title disclosure while retaining collapsed badges", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(2) as never, revision: 1, expiresAt: "" });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const section = screen.getByRole("heading", { name: "项目经历" }).closest<HTMLElement>("section")!;
  const [first, second] = within(section).getAllByRole("article");
  expect(within(first).getByText("条目 1")).toHaveClass("proof-entry-index");
  expect(within(second).getByText("条目 2")).toHaveClass("proof-entry-index");
  const down = within(first).getByRole("button", { name: "下移" });
  expect(down).toHaveClass("proof-icon-btn");
  expect(down).toHaveTextContent("↓");
  expect(within(first).getByRole("button", { name: "上移" })).toBeDisabled();
  const head = within(section.firstElementChild as HTMLElement);
  expect(head.getAllByRole("button")).toHaveLength(2);
  expect(head.queryByRole("checkbox")).toBeNull();
  const collapse = head.getByRole("button", { name: "收起项目经历" });
  expect(collapse).toHaveTextContent("▼");
  expect(collapse).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(collapse);
  const expand = head.getByRole("button", { name: "展开项目经历" });
  expect(expand).toHaveTextContent("▶");
  expect(expand).toHaveAttribute("aria-expanded", "false");
  expect(head.getByText("已识别 2 条")).toBeVisible();
  expect(head.queryByRole("button", { name: "隐藏模块" })).toBeNull();
  expect(within(section).queryByRole("article")).toBeNull();
  view.unmount();
});

// editor.html：返回 / 保存草稿 / 重新解析并入顶栏小号按钮，页面不再有独立状态行；
// 保存状态与模块进度合并进底部确认栏的摘要（保持全页唯一 role=status）
it("moves save, reparse and back actions into the top bar and drops the status row", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(1, true) as never, revision: 1, expiresAt: "" });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  await screen.findByRole("heading", { name: "基本信息" });
  // 页面里有多个 <header>（步骤标题、对话框），顶栏按类名取
  const bar = within(document.querySelector<HTMLElement>("header.workflow-nav")!);
  expect(bar.getByRole("link", { name: "回到上一步" })).toHaveAttribute("href", "/upload");
  const save = bar.getByRole("button", { name: "保存草稿" });
  expect(save).toHaveClass("proof-button--sm");
  expect(bar.getByRole("button", { name: "重新解析原 PDF" })).toHaveClass("proof-button--sm");
  expect(screen.queryByRole("button", { name: "对无文字页尝试本机 OCR" })).not.toBeInTheDocument();
  expect(document.querySelector(".proof-status-row")).toBeNull();
  const summary = screen.getByRole("status");
  expect(summary).toHaveClass("proof-confirm-summary");
  expect(summary).toHaveTextContent(/草稿已保存|草稿已于 \d{2}:\d{2} 自动保存/);
  // 顶栏的保存按钮仍走原保存流程：未改动时给出「无待保存修改」反馈
  fireEvent.click(save);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/草稿已保存/));
  view.unmount();
});

it("reorders supplement images from the entry row and saves the new order immediately", async () => {
  const draft = normalizeResumeDraft(draftWithProjects(1, false, ["block_1"]));
  draft.sections[5].items[0].supplements = { text: "", links: [],
    images: [{ imageId: "img_1", caption: "" }, { imageId: "img_2", caption: "" }] };
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: "" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const entry = screen.getByRole("article", { name: "项目经历条目 1" });
  toggleSupplements(entry);
  const row = (index: number) => within(entry).getByRole("img", { name: `补充图片 ${index}` }).closest<HTMLElement>(".proof-supplement-image")!;
  expect(within(row(1)).getByRole("button", { name: "上移图片 1" })).toBeDisabled();
  expect(within(row(2)).getByRole("button", { name: "下移图片 2" })).toBeDisabled();
  fireEvent.click(within(row(2)).getByRole("button", { name: "上移图片 2" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.some(([, saved]) =>
    saved.sections[5].items[0].supplements?.images.map(image => image.imageId).join() === "img_2,img_1")).toBe(true));
  const saved = vi.mocked(resumeApi.save).mock.calls.find(([, saved]) =>
    saved.sections[5].items[0].supplements?.images[0].imageId === "img_2")![1].sections[5].items[0];
  expect(saved.supplements?.images.map(image => image.imageId)).toEqual(["img_2", "img_1"]);
  expect(saved.editedFields).toContain("supplements");
  await waitFor(() => expect(within(entry).getByRole("img", { name: "补充图片 1" })).toHaveAttribute("src", "/api/resumes/resume-1/images/img_2"));
});

it("reorders images per entry without touching another entry that references the same image", async () => {
  const draft = draftWithProjects(2);
  const [first, second] = draft.sections.find(section => section.kind === "projects")!.items;
  const shared = { imageId: "shared", caption: "" };
  Object.assign(first, { supplements: { text: "", links: [], images: [{ imageId: "only-first", caption: "" }, shared] } });
  Object.assign(second, { supplements: { text: "", links: [], images: [shared, { imageId: "only-second", caption: "" }] } });
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: "" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const entry = screen.getByRole("article", { name: "项目经历条目 1" });
  toggleSupplements(entry);
  fireEvent.click(within(entry).getByRole("button", { name: "上移图片 2" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.some(([, saved]) =>
    saved.sections.find(s => s.kind === "projects")!.items[0].supplements?.images[0].imageId === "shared")).toBe(true));
  const saved = vi.mocked(resumeApi.save).mock.calls.find(([, saved]) =>
    saved.sections.find(s => s.kind === "projects")!.items[0].supplements?.images[0].imageId === "shared")![1];
  const items = saved.sections.find(s => s.kind === "projects")!.items;
  expect(items[0].supplements?.images.map(image => image.imageId)).toEqual(["shared", "only-first"]);
  expect(items[1].supplements?.images.map(image => image.imageId)).toEqual(["shared", "only-second"]);
});

it("shows upload validation errors beside ordinary supplements and clears them on success", async () => {
  const article = await openFirstProject(draftWithProjects(1));
  const entry = within(article);
  toggleSupplements(article);
  const oversized = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
  fireEvent.change(entry.getByLabelText("上传图片"), { target: { files: [oversized] } });
  expect(await entry.findByRole("alert")).toHaveTextContent("每张图片不超过 5MB。");
  expect(resumeApi.uploadImage).not.toHaveBeenCalled();
  vi.mocked(resumeApi.uploadImage).mockResolvedValue({ imageId: "img_1" });
  fireEvent.change(entry.getByLabelText("上传图片"), { target: { files: [new File([new Uint8Array([1])], "ok.png", { type: "image/png" })] } });
  await entry.findByRole("img", { name: /补充图片/ });
  expect(entry.queryByRole("alert")).toBeNull();
});

it("drops one file through the image upload path and disables repeated submissions", async () => {
  const article = await openFirstProject(draftWithProjects(1));
  const entry = within(article);
  toggleSupplements(article);
  expect(entry.getAllByRole("region").map(region => region.getAttribute("aria-label")))
    .toEqual(["图片", "文字补充", "相关链接"]);
  const input = entry.getByLabelText("上传图片");
  const dropZone = input.closest("label")!;
  const file = new File(["image"], "drop.png", { type: "image/png" });
  const invalid = new File(["not image"], "drop.txt", { type: "text/plain" });
  const dataTransfer = { types: ["Files"], files: [file], dropEffect: "none" };
  fireEvent.drop(dropZone, { dataTransfer: { ...dataTransfer, files: [file, file] } });
  expect(entry.getByRole("alert")).toHaveTextContent("请逐张上传图片。");
  fireEvent.drop(dropZone, { dataTransfer: { ...dataTransfer, files: [invalid] } });
  expect(entry.getByRole("alert")).toHaveTextContent("仅支持 PNG、JPG 或 WebP 图片。");
  expect(resumeApi.uploadImage).not.toHaveBeenCalled();

  let finishUpload!: (value: { imageId: string }) => void;
  vi.mocked(resumeApi.uploadImage).mockImplementation(() => new Promise(resolve => { finishUpload = resolve; }));
  fireEvent.dragEnter(dropZone, { dataTransfer });
  expect(dropZone).toHaveAttribute("data-dragging");
  fireEvent.drop(dropZone, { dataTransfer });
  expect(dropZone).not.toHaveAttribute("data-dragging");
  expect(input).toBeDisabled();
  expect(entry.getByText("正在上传图片…")).toBeVisible();
  fireEvent.drop(dropZone, { dataTransfer });
  expect(resumeApi.uploadImage).toHaveBeenCalledExactlyOnceWith("resume-1", file, "proj-1");
  await act(async () => { finishUpload({ imageId: "drag_img" }); });
  expect(input).toBeEnabled();
  expect(entry.getByRole("img", { name: "补充图片 1" })).toBeVisible();
});

it("groups move and delete, keeps only valid destinations and returns focus on Escape", async () => {
  const article = await openFirstProject(draftWithProjects(1));
  const entry = within(article);
  expect(entry.queryByRole("button", { name: /拖动条目|上移|下移|图片/ })).toBeNull();
  const move = entry.getByRole("button", { name: "+ 移动到" });
  const remove = entry.getByRole("button", { name: "删除条目" });
  expect(move.closest(".proof-entry-edit-actions")).toContainElement(remove);
  fireEvent.click(move);
  const choices = within(entry.getByRole("group", { name: "移动项目经历条目 1 到其他模块" }));
  expect(choices.queryByRole("button", { name: "项目经历" })).toBeNull();
  expect(choices.queryByRole("button", { name: "基本信息" })).toBeNull();
  const destination = choices.getByRole("button", { name: "校园经历" });
  destination.focus();
  fireEvent.keyDown(destination, { key: "Escape" });
  expect(move).toHaveFocus();
  expect(move).toHaveAttribute("aria-expanded", "false");
});

it("wraps the content of an untouched agent entry in the AI suggestion card", async () => {
  const entry = await openFirstProject(draftWithSource());
  expect(within(entry).getByText("AI 建议")).toBeInTheDocument();
  expect(within(entry).getByRole("button", { name: "接受建议" })).toBeInTheDocument();
  expect(within(entry).getByRole("button", { name: "保留原文" })).toBeInTheDocument();
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue("描述");
  expect(within(entry).queryByText(/内容已确认|已改用原文/)).toBeNull();
  expect(within(entry).queryByRole("button", { name: "撤销" })).toBeNull();
});

it("keeps the content and marks it confirmed when the suggestion is accepted", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "接受建议" }));
  expect(within(entry).getByText("✓ 内容已确认")).toBeInTheDocument();
  expect(within(entry).queryByRole("button", { name: "接受建议" })).toBeNull();
  expect(within(entry).getByRole("button", { name: "改用原文" })).toBeInTheDocument();
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue("描述");
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject()).toMatchObject({ details: "描述", sourceText: SOURCE, editedFields: ["details"] });
});

it("fills the content with the source text when the author keeps the source", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "保留原文" }));
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue(SOURCE);
  expect(within(entry).getByText("✓ 已改用原文，作品集将直接展示这段内容")).toBeInTheDocument();
  expect(within(entry).queryByRole("button", { name: "改用原文" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject()).toMatchObject({ details: SOURCE, sourceText: SOURCE, editedFields: ["details"] });
});

it("shows the card as confirmed once the content is edited by hand", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.change(within(entry).getByLabelText("呈现内容（可编辑）"), { target: { value: "手改后的要点" } });
  expect(within(entry).getByText("✓ 内容已确认")).toBeInTheDocument();
  expect(within(entry).queryByRole("button", { name: "保留原文" })).toBeNull();
});

it("hides the card on basic info even with source text", async () => {
  const draft = draftWithSource();
  Object.assign(draft.sections[0].items[0], { sourceText: "张三 13800000000" });
  await openFirstProject(draft);
  fireEvent.click(checklist().getByRole("button", { name: /基本信息/ }));
  const basic = screen.getByRole("article", { name: "基本信息条目" });
  expect(within(basic).queryByText("AI 建议")).toBeNull();
  expect(within(basic).queryByRole("button", { name: "接受建议" })).toBeNull();
});

it("hides the card on entries the author added", async () => {
  const entry = await openFirstProject(draftWithSource({ origin: "user" }));
  expect(within(entry).queryByText("AI 建议")).toBeNull();
  expect(within(entry).queryByRole("button", { name: "接受建议" })).toBeNull();
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue("描述");
});

it("disables keeping the source while an unchecked field value is in it, until the field is checked", async () => {
  const entry = await openFirstProject(draftWithSource({ sourceText: "联系方式 13800000000",
    facts: [{ key: "custom-phone", label: "电话", value: "13800000000", included: false }] }));
  expect(within(entry).getByRole("button", { name: "保留原文" })).toBeDisabled();
  expect(within(entry).getByText("原文包含未勾选的字段，请先在详情原文中删改。")).toBeInTheDocument();
  fireEvent.click(within(entry).getByRole("checkbox", { name: "用于网站" }));
  expect(within(entry).getByRole("button", { name: "保留原文" })).toBeEnabled();
  expect(within(entry).queryByText("原文包含未勾选的字段，请先在详情原文中删改。")).toBeNull();
});

it("warns about lengthy source text without disabling the choice", async () => {
  const lengthy = "字".repeat(481);
  const entry = await openFirstProject(draftWithSource({ sourceText: lengthy }));
  expect(within(entry).getByText("原文较长，部分风格会折叠或撑高卡片。")).toBeInTheDocument();
  expect(within(entry).getByRole("button", { name: "保留原文" })).toBeEnabled();
  fireEvent.click(within(entry).getByRole("button", { name: "保留原文" }));
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue(lengthy);
});

it("restores the AI summary and drops the mark when keeping the source is undone", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "保留原文" }));
  fireEvent.click(within(entry).getByRole("button", { name: "撤销" }));
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue("描述");
  expect(within(entry).getByRole("button", { name: "接受建议" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject()).toMatchObject({ details: "描述", sourceText: SOURCE, editedFields: [] });
});

it("returns to a confirmed entry after undoing a later switch to the source", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "接受建议" }));
  fireEvent.change(within(entry).getByLabelText("呈现内容（可编辑）"), { target: { value: "确认时改过的要点" } });
  fireEvent.click(within(entry).getByRole("button", { name: "改用原文" }));
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue(SOURCE);
  fireEvent.click(within(entry).getByRole("button", { name: "撤销" }));
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue("确认时改过的要点");
  expect(within(entry).getByText("✓ 内容已确认")).toBeInTheDocument();
});

it("clears the confirmed mark when acceptance is undone", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "接受建议" }));
  fireEvent.click(within(entry).getByRole("button", { name: "撤销" }));
  expect(within(entry).getByRole("button", { name: "接受建议" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject()).toMatchObject({ details: "描述", editedFields: [] });
});

it("forgets the undo point once the content is edited after switching to the source", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "保留原文" }));
  fireEvent.change(within(entry).getByLabelText("呈现内容（可编辑）"), { target: { value: "在原文基础上清理过的内容" } });
  expect(within(entry).getByText("✓ 内容已确认")).toBeInTheDocument();
  // 最初的撤销点已被这一次改用原文覆盖：撤销恢复的是清理过的内容，不是最初的 AI 整理
  fireEvent.click(within(entry).getByRole("button", { name: "改用原文" }));
  fireEvent.click(within(entry).getByRole("button", { name: "撤销" }));
  expect(within(entry).getByLabelText("呈现内容（可编辑）")).toHaveValue("在原文基础上清理过的内容");
  expect(within(entry).getByText("✓ 内容已确认")).toBeInTheDocument();
});

it("offers no undo for the source after the page reloads", async () => {
  // 刷新后撤销点不在：内容与原文相同且带标记 → 已改用原文，但没有「撤销」
  const entry = await openFirstProject(draftWithSource({ details: SOURCE, editedFields: ["details"] }));
  expect(within(entry).getByText("✓ 已改用原文，作品集将直接展示这段内容")).toBeInTheDocument();
  expect(within(entry).queryByRole("button", { name: "撤销" })).toBeNull();
});

it("counts undecided AI suggestions in the module badge until each one is settled", async () => {
  const draft = draftWithProjects(2);
  draft.sections.find((section) => section.kind === "projects")!.items.forEach((item) => Object.assign(item, { sourceText: "PDF 原文" }));
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const section = screen.getByRole("heading", { name: "项目经历" }).closest("section")!;
  const aiBadge = () => within(section).queryByText(/^\d+ 条 AI 建议$/);
  expect(aiBadge()).toHaveTextContent("2 条 AI 建议");
  expect(aiBadge()).toHaveAttribute("data-state", "ai");
  expect(within(section).getByText("已识别 2 条")).toBeInTheDocument();
  fireEvent.click(within(screen.getByRole("article", { name: "项目经历条目 1" })).getByRole("button", { name: "接受建议" }));
  expect(aiBadge()).toHaveTextContent("1 条 AI 建议");
  fireEvent.click(within(screen.getByRole("article", { name: "项目经历条目 2" })).getByRole("button", { name: "保留原文" }));
  expect(aiBadge()).toBeNull();
});

it("lets the author continue to style while suggestions are undecided", async () => {
  // 草稿无改动时 flush 不发请求，所以先改一个无关字段再确认。
  // 改过的草稿须是 v2 形状（服务端落盘的都是 v2）：v1 形状带上 editedFields 过不了确认时的投影校验
  const entry = await openFirstProject(normalizeResumeDraft(draftWithSource()));
  const confirm = screen.getByRole("button", { name: "确认并选择风格 →" });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.change(within(entry).getByLabelText("标题"), { target: { value: "改过的项目标题" } });
  expect(within(entry).getByRole("button", { name: "保留原文" })).toBeInTheDocument();
  vi.mocked(resumeApi.save).mockClear();
  fireEvent.click(confirm);
  await expectNavigation(async () => {
    await waitFor(() => expect(resumeApi.save).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

it("splits the two wide columns with a splitter that resizes the source panel", async () => {
  localStorage.removeItem(SOURCE_PANEL_WIDTH_KEY);
  try {
    vi.mocked(resumeApi.read).mockResolvedValue({ draft: normalizeResumeDraft(fixture), revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    render(<StrictMode><ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} /></StrictMode>);
    const splitter = await screen.findByRole("separator", { name: "调整原文面板宽度" });
    const panel = screen.getByRole("complementary", { name: "原 PDF 预览" });
    expect(splitter).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toContainElement(splitter);
    expect(panel.previousElementSibling).toHaveClass("proof-editor-column");
    // jsdom 没有布局：给出右栏 320px、中栏 800px（间距 24px）的矩形
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({ left: 1024, right: 1344, width: 320, top: 0, bottom: 600, height: 600, x: 1024, y: 0 } as DOMRect);
    vi.spyOn(document.querySelector(".proof-editor-column")!, "getBoundingClientRect")
      .mockReturnValue({ left: 200, right: 1000, width: 800, top: 0, bottom: 600, height: 600, x: 200, y: 0 } as DOMRect);
    fireEvent.keyDown(splitter, { key: "ArrowLeft" });
    expect(panel.closest<HTMLElement>(".proof-confirm-layout")!.style.getPropertyValue("--proof-source-width")).toBe("336px");
    expect(localStorage.getItem(SOURCE_PANEL_WIDTH_KEY)).toBe("336");
  } finally {
    localStorage.removeItem(SOURCE_PANEL_WIDTH_KEY);
  }
});

it("reopens the editor at the source panel width the author left it", async () => {
  localStorage.setItem(SOURCE_PANEL_WIDTH_KEY, "480");
  try {
    vi.mocked(resumeApi.read).mockResolvedValue({ draft: normalizeResumeDraft(fixture), revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    render(<StrictMode><ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} /></StrictMode>);
    const splitter = await screen.findByRole("separator", { name: "调整原文面板宽度" });
    expect(splitter.closest<HTMLElement>(".proof-confirm-layout")!.style.getPropertyValue("--proof-source-width")).toBe("480px");
    expect(splitter).toHaveAttribute("aria-valuenow", "480");
  } finally {
    localStorage.removeItem(SOURCE_PANEL_WIDTH_KEY);
  }
});


it.each(['email', 'phone'] as const)('continues to style with only %s filled as the contact', async key => {
  const draft = normalizeResumeDraft(fixture);
  for (const fact of draft.sections[0].items[0].facts) {
    fact.included = fact.key === 'name' || fact.key === key;
    if (fact.key === key) fact.value = key === 'email' ? 'only@example.test' : '13800000000';
  }
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:''});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,next) => ({draft:next,revision:2,expiresAt:''}));
  render(<StrictMode><ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/></StrictMode>);
  await screen.findByLabelText('姓名');
  expect(screen.getByLabelText(key === 'email' ? '电话' : '邮箱')).toHaveValue('');
  fireEvent.change(screen.getByLabelText('姓名'), {target:{value:'仅一种联系方式的作者'}});
  await expectNavigation(async () => { fireEvent.click(screen.getByRole('button',{name:'确认并选择风格 →'})); });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('opens the identity form from the missing-contact hint after another module is selected', async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections[0].items[0].facts.forEach(fact => { fact.included = false; });
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:''});
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  await screen.findByLabelText('姓名');
  fireEvent.click(checklist().getByRole('button',{name:/项目经历/}));
  expect(screen.queryByLabelText('姓名')).toBeNull();
  fireEvent.click(screen.getByRole('link',{name:'返回基本信息 ↑'}));
  expect(screen.getByLabelText('姓名')).toBeVisible();
  expect(screen.getByLabelText('邮箱')).toBeVisible();
  expect(screen.getByLabelText('电话')).toBeVisible();
});


it('preserves private legacy supplement links when recovering and saving the identity form', async () => {
  const draft = normalizeResumeDraft(fixture), edited = structuredClone(draft);
  const supplements = {text:'旧私有补充',links:[{url:'https://',label:'未完成的私有链接'}],images:[]};
  edited.sections[0].items[0].supplements = {...supplements,links:[...supplements.links,{url:'',label:''}]};
  const expiresAt = '2099-01-01T00:00:00Z';
  const delta = localDraft.makeLocalDelta(draft,edited,'scope-private-link','resume-1',expiresAt);
  const readCache = vi.spyOn(localDraft,'getLocalDelta').mockResolvedValueOnce(delta);
  try {
    vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt,cacheScope:'scope-private-link'});
    vi.mocked(resumeApi.save).mockImplementation(async (_id,next) => ({
      draft:{...validateResumeDraftV2(next,sourceFixture),revision:next.revision+1},revision:next.revision+1,expiresAt
    }));
    render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
    fireEvent.click(await screen.findByRole('button',{name:'恢复本机修改'}));
    fireEvent.change(screen.getByLabelText('姓名'),{target:{value:'恢复后更新的作者'}});
    fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
    await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
    const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1];
    expect(saved.sections[0].items[0].supplements).toEqual(supplements);
    expect(JSON.stringify(projectConfirmedResumeV3(saved))).not.toContain('未完成的私有链接');
    await expectNavigation(async () => {fireEvent.click(screen.getByRole('button',{name:'确认并选择风格 →'}));});
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {readCache.mockRestore();}
});

it.each(['example.test',''])('keeps an out-of-contract private link %j as an input error without autosave retries', async url => {
  const draft = normalizeResumeDraft(fixture), edited = structuredClone(draft);
  edited.sections[0].items[0].supplements = {text:'',links:[{url,label:'未完成链接'}],images:[]};
  const expiresAt = '2099-01-01T00:00:00Z';
  const delta = localDraft.makeLocalDelta(draft,edited,'scope-invalid-private','resume-1',expiresAt);
  const readCache = vi.spyOn(localDraft,'getLocalDelta').mockResolvedValueOnce(delta);
  try {
    vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt,cacheScope:'scope-invalid-private'});
    vi.mocked(resumeApi.save).mockImplementation(async (_id,next) => ({
      draft:validateResumeDraftV2(next,sourceFixture),revision:next.revision,expiresAt
    }));
    render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
    fireEvent.click(await screen.findByRole('button',{name:'恢复本机修改'}));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('姓名'),{target:{value:'更新作者'}});
    await act(async () => {await vi.advanceTimersByTimeAsync(12000);});
    expect(screen.getByRole('status')).toHaveTextContent('链接地址无效');
    expect(screen.getByRole('status')).not.toHaveTextContent('保存失败');
    expect(resumeApi.save).not.toHaveBeenCalled();
  } finally {vi.useRealTimers();readCache.mockRestore();}
});

it('locates an ordinary invalid link without treating schema-valid private basic materials as the error', async () => {
  const draft = normalizeResumeDraft(draftWithProjects(1,false,['block_1']));
  draft.sections[0].items[0].supplements = {text:'',links:[{url:'https://',label:'旧私有链接'}],images:[]};
  const project = draft.sections.find(section => section.kind === 'projects')!.items[0];
  project.supplements = {text:'',links:[{url:'https://',label:'待修正的项目链接'}],images:[]};
  const article = await openFirstProject(draft);
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  expect(await screen.findByRole('alert')).toHaveTextContent(/HTTP/);
  expect(article.querySelector('details.proof-supplement-disclosure')).toHaveAttribute('open');
  expect(within(article).getByLabelText('相关链接 1')).toHaveFocus();
});
