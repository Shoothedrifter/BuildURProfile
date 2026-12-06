import { beforeEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fixture from "../../../../../../packages/contracts/fixtures/resume-draft.v1.json";
import { normalizeResumeDraft, projectConfirmedResumeV3 } from "../../../../../../packages/contracts/src/resume-draft";
import ResumeEditorPage from "./page";
import { resumeApi } from "../../../lib/resumeApi";
import * as localDraft from "../../../lib/resumeLocalDraft";
import { SOURCE_PANEL_WIDTH_KEY } from "../../../components/SourceColumnResizer";

vi.mock("../../../lib/resumeApi", () => ({ resumeApi: {
  read: vi.fn(), save: vi.fn(), remove: vi.fn(), blocks: vi.fn(),
  createCandidate:vi.fn(),candidate:vi.fn(),applyCandidate:vi.fn(),cancelCandidate:vi.fn(),
  versions:vi.fn().mockResolvedValue({versions:[]}),version:vi.fn(),restore:vi.fn(),
  pendingImages: vi.fn().mockResolvedValue({images:[]}),
  uploadImage: vi.fn(), deleteImage: vi.fn().mockResolvedValue({ok:true}),
  sourceUrl: (id: string) => `/api/resumes/${id}/source`,
  imageUrl: (id: string, imageId: string) => `/api/resumes/${id}/images/${imageId}`
} }));

// 在 fixture 基础上注入若干项目条目，便于验证模块折叠、待确认与条目操作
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

// 模块头的收起 / 展开图标按钮 aria-label 含模块名（「收起项目经历」），按名称全页查找会撞车；
// 展开模块一律点左栏清单里的那一项，查找范围限定在清单 nav 内
const checklist = () => within(screen.getByRole("navigation", { name: "模块核对清单" }));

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
  vi.mocked(resumeApi.pendingImages).mockReset().mockResolvedValue({images:[]});
});

it("adds a named email, lets the author publish it and preserves it after saving", async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections[0].items[0].facts = draft.sections[0].items[0].facts.filter(fact=>fact.key!=="email");
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:"2026-12-09T00:00:00Z"});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,next)=>({draft:next,revision:2,expiresAt:"2026-12-09T00:00:00Z"}));
  const view = render(<ResumeEditorPage params={Promise.resolve({resumeId:"resume-1"})}/>);
  const basic = (await screen.findByRole("heading",{name:"基本信息"})).closest("section")!;
  fireEvent.click(within(basic).getByRole("button",{name:"添加字段"}));
  fireEvent.change(within(basic).getByLabelText("字段名称"),{target:{value:"邮箱"}});
  fireEvent.change(within(basic).getByLabelText("字段内容"),{target:{value:"manual@example.test"}});
  fireEvent.click(within(basic).getByRole("button",{name:"确认添加字段"}));
  const row = within(basic).getByLabelText("邮箱").closest(".proof-fact-row")!;
  const publish = within(row as HTMLElement).getByRole("checkbox",{name:"用于网站"});
  expect(publish).not.toBeChecked();
  fireEvent.click(publish);
  fireEvent.click(screen.getByRole("button",{name:"保存草稿"}));
  await waitFor(()=>expect(resumeApi.save).toHaveBeenCalled());
  const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1];
  expect(projectConfirmedResumeV3(saved).profile.email).toBe("manual@example.test");
  view.unmount();
  vi.mocked(resumeApi.read).mockResolvedValue({draft:saved,revision:2,expiresAt:"2026-12-09T00:00:00Z"});
  render(<ResumeEditorPage params={Promise.resolve({resumeId:"resume-1"})}/>);
  expect(await screen.findByLabelText("邮箱")).toHaveValue("manual@example.test");
});

it("repairs a previously added custom phone when its field name is corrected", async () => {
  const draft = normalizeResumeDraft(fixture), item = draft.sections[0].items[0];
  item.facts = item.facts.filter(fact=>fact.key!=="phone");
  item.facts.push({key:"custom-old",label:"新字段",value:"139-2468-1357",included:true});
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:"2026-12-09T00:00:00Z"});
  render(<ResumeEditorPage params={Promise.resolve({resumeId:"resume-1"})}/>);
  const fieldName = await screen.findByLabelText("字段名称");
  fireEvent.change(fieldName,{target:{value:"手机号"}});
  fireEvent.blur(fieldName);
  const row = screen.getByLabelText("手机号").closest(".proof-fact-row")!;
  expect(within(row as HTMLElement).getByRole("checkbox",{name:"用于网站"})).not.toBeChecked();
  expect(screen.getByLabelText("手机号")).toHaveValue("139-2468-1357");
});

it("keeps the add-field form open instead of overwriting an existing email", async () => {
  const draft = normalizeResumeDraft(fixture);
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:"2026-12-09T00:00:00Z"});
  render(<ResumeEditorPage params={Promise.resolve({resumeId:"resume-1"})}/>);
  const basic = (await screen.findByRole("heading",{name:"基本信息"})).closest("section")!;
  fireEvent.click(within(basic).getByRole("button",{name:"添加字段"}));
  fireEvent.change(within(basic).getByLabelText("字段名称"),{target:{value:"邮箱"}});
  fireEvent.change(within(basic).getByLabelText("字段内容"),{target:{value:"different@example.test"}});
  fireEvent.click(within(basic).getByRole("button",{name:"确认添加字段"}));
  expect(within(basic).getByRole("alert")).toHaveTextContent("已有邮箱字段");
  expect(within(basic).getByLabelText("字段内容")).toHaveValue("different@example.test");
  expect(within(basic).getByLabelText("email")).toHaveValue("synthetic@example.test");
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
  fireEvent.click(within(projectSection).getByRole('button',{name:'模块上移'}));
  fireEvent.click(checklist().getByRole('button',{name:/项目经历/}));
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
  const draft = normalizeResumeDraft(fixture);
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:'2026-12-09T00:00:00Z'});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,next) => ({draft:next,revision:2,expiresAt:'2026-12-09T00:00:00Z'}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  const basic = (await screen.findByRole('heading',{name:'基本信息'})).closest('section')!;
  fireEvent.change(within(basic).getByLabelText('标题'),{target:{value:'用户修改'}});
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(()=>expect(resumeApi.save).toHaveBeenCalled());
  expect(vi.mocked(resumeApi.save).mock.calls[0][1].sections[0].items[0].editedFields).toContain('title');
});

it("edits the entry source text shown in the showcase detail expansion", async () => {
  const draft = normalizeResumeDraft(fixture);
  // Agent 逐字填充的详情原文先进入编辑区，用户可删改
  draft.sections[0].items[0].sourceText = "既有原文";
  vi.mocked(resumeApi.read).mockResolvedValue({draft,revision:1,expiresAt:'2026-12-09T00:00:00Z'});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,next) => ({draft:next,revision:2,expiresAt:'2026-12-09T00:00:00Z'}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  const basic = (await screen.findByRole('heading',{name:'基本信息'})).closest('section')!;
  expect(within(basic).getByText('基本信息原文仅留在草稿中供核对，不进入作品集。')).toBeInTheDocument();
  const sourceText = within(basic).getByLabelText(/详情原文/);
  expect(sourceText).toHaveDisplayValue('既有原文');
  expect(within(basic).getByText('4/12000')).toBeInTheDocument();
  fireEvent.change(sourceText,{target:{value:'负责整体前端架构'}});
  expect(within(basic).getByText('8/12000')).toBeInTheDocument();
  // 超过 12000 字符的输入按字符截断
  fireEvent.change(sourceText,{target:{value:'a'.repeat(12005)}});
  expect(within(basic).getByText('12000/12000')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(()=>expect(resumeApi.save).toHaveBeenCalled());
  const savedItem = vi.mocked(resumeApi.save).mock.calls.at(-1)![1].sections[0].items[0];
  expect(savedItem.sourceText).toHaveLength(12000);
  expect(savedItem.editedFields).toContain('sourceText');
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
  expect(screen.queryByText(/请在基本信息中勾选姓名，以及邮箱或电话，再继续。/)).not.toBeInTheDocument();
});

it("marks age as private draft data rather than a publishable contact field", async () => {
  const draft = structuredClone(fixture);
  draft.sections.find(section => section.kind === "basicInfo")!.items[0].facts.push({ key: "age", label: "年龄", value: "30", included: true });
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const basic = (await screen.findByRole("heading", { name: "基本信息" })).closest("section")!;
  const age = within(basic).getByDisplayValue("30").closest(".proof-fact-row")!;
  expect(within(age as HTMLElement).queryByRole("checkbox")).toBeNull();
  expect(age).toHaveTextContent("不进入作品集");
});

it("explains missing contact selection beside the confirm action", async () => {
  const draft = structuredClone(fixture);
  const basic = draft.sections.find((section) => section.kind === "basicInfo")!;
  basic.visible = false;
  basic.items[0].included = false;
  basic.items[0].facts.forEach((fact) => { fact.included = false; });
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const confirm = await screen.findByRole("button", { name: "确认并选择风格 →" });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(screen.getByText(/请在基本信息中勾选姓名，以及邮箱或电话/)).toBeInTheDocument();
  fireEvent.click(confirm);
  // 确认失败同样走挽留弹窗：文案就近展示且草稿不被提交
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("请在基本信息中勾选姓名，以及邮箱或电话");
  expect(vi.mocked(resumeApi.save)).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  const basicModule = screen.getByRole("heading", { name: "基本信息" }).closest("section")!;
  const factChecks = within(basicModule).getAllByRole("checkbox", { name: "用于网站" });
  fireEvent.click(factChecks[0]);
  fireEvent.click(factChecks[1]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByText(/请在基本信息中勾选姓名，以及邮箱或电话，再继续。/)).not.toBeInTheDocument();
});

it("keeps field-level privacy controls for required identity", async () => {
  const draft = structuredClone(fixture);
  const basic = draft.sections.find((section) => section.kind === "basicInfo")!;
  basic.visible = true;
  basic.items[0].included = false;
  basic.items[0].facts[0].included = true;
  basic.items[0].facts[1].included = true;
  basic.items[0].facts[2].included = false;
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });

  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);

  await screen.findByRole("heading", { name: "基本信息" });
  expect(screen.queryByText("展示此条")).not.toBeInTheDocument();
  expect(screen.getAllByRole("checkbox", { name: "用于网站" })).toHaveLength(3);
  expect(screen.queryByText(/请在基本信息中勾选姓名，以及邮箱或电话，再继续。/)).not.toBeInTheDocument();
});

it("shows all ten modules, a private PDF preview, and saves manual additions", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, draft) => ({ draft: { ...draft, revision: 2 },
    revision: 2, expiresAt: "2026-12-09T00:00:00Z" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  expect(await screen.findByRole("heading", { name: "实习 / 工作经历" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "校园经历" })).toBeInTheDocument();
  // 十个模块 + 「确认进度」；原 PDF 面板标题已由页签「PDF 原文」取代，不再单独计数
  expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(11);
  expect(screen.getByRole("heading", { name: /确认进度/ })).toBeInTheDocument();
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

it("tracks pending modules in the checklist and expands them on demand", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(1, true) as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  expect(await screen.findByRole("heading", { name: "实习 / 工作经历" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "确认进度 9 / 10" })).toBeInTheDocument();
  // 待确认模块数在底部确认栏摘要里（独立状态行已并入顶栏 / 底栏）
  expect(within(screen.getByRole("button", { name: "确认并选择风格 →" }).closest<HTMLElement>(".proof-actions")!)
    .getByText("还有 1 个模块待确认")).toHaveAttribute("data-pending", "true");
  // 模块默认折叠，只展开基本信息
  expect(screen.queryByRole("button", { name: "添加项目经历" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^1 项目经历 · 1 条待确认$/ }));
  expect(screen.getByRole("button", { name: "添加项目经历" })).toBeInTheDocument();
  expect(screen.getByText(/AI 识别置信度较低/)).toBeInTheDocument();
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

it("keeps a hidden module's data with a notice", async () => {
  const draft = structuredClone(fixture);
  draft.sections.find((section) => section.kind === "awards")!.visible = false;
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  expect(await screen.findByRole("heading", { name: "实习 / 工作经历" })).toBeInTheDocument();
  fireEvent.click(checklist().getByRole("button", { name: /荣誉奖项/ }));
  expect(screen.getByText(/已隐藏，不进入生成网站/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "显示模块" }));
  expect(screen.queryByText(/已隐藏，不进入生成网站/)).not.toBeInTheDocument();
});

it("shows the original PDF text beside agent entries, not manual ones", async () => {
  const draft = structuredClone(fixture);
  const basicItem = draft.sections.find((section) => section.kind === "basicInfo")!.items[0];
  basicItem.sourceBlockIds = ["block_1", "block_1b"];
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.blocks).mockResolvedValue({ blocks: [
    { blockId: "block_1", page: 1, readingOrder: 0, text: "张三 前端工程师" },
    { blockId: "block_1b", page: 1, readingOrder: 1, text: "zhang@example.com" }
  ] });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const basicSection = (await screen.findByRole("heading", { name: "基本信息" })).closest("section")!;
  expect(vi.mocked(resumeApi.blocks)).toHaveBeenCalledWith("resume-1");
  expect(within(basicSection).getByText(/原文对照/)).toBeInTheDocument();
  expect(within(basicSection).getByText(/张三 前端工程师/)).toBeInTheDocument();
  expect(within(basicSection).getByText(/zhang@example.com/)).toBeInTheDocument();
  // 相邻摘录同处一页时页码只标一次，避免逐行重复的视觉噪音
  expect(within(basicSection).getAllByText(/第 1 页/)).toHaveLength(1);
  // 手动新增的条目没有 PDF 来源，不显示原文对照
  fireEvent.click(within(basicSection).getByRole("button", { name: "添加基本信息" }));
  const articles = within(basicSection).getAllByRole("article");
  expect(within(articles[articles.length - 1]).queryByText(/原文对照/)).not.toBeInTheDocument();
});

it("keeps editing usable when the source excerpt request fails", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.blocks).mockRejectedValue(new Error("网络异常"));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  expect(await screen.findByRole("heading", { name: "基本信息" })).toBeInTheDocument();
  await waitFor(() => expect(vi.mocked(resumeApi.blocks)).toHaveBeenCalled());
  expect(screen.queryByText(/原文对照/)).not.toBeInTheDocument();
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
  fireEvent.change(entry.getByLabelText('内容'), { target: { value: '粉丝增长30%' } });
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

it('can disable the legacy highlight fallback without hiding the awards module', async () => {
  const draft = normalizeResumeDraft(fixture);
  const awards = draft.sections.find(section => section.kind === 'awards')!;
  awards.items = [{ ...draft.sections[0].items[0], itemId: 'awards-1', title: '竞赛成绩', details: '共获奖项20项' }];
  vi.mocked(resumeApi.read).mockResolvedValue({draft, revision: 1, expiresAt: '2099-01-01T00:00:00Z'});
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: '2099-01-01T00:00:00Z' }));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  await screen.findByRole('heading', { name: '基本信息' });
  fireEvent.click(checklist().getByRole('button', { name: /荣誉奖项/ }));
  const entry = within(screen.getByRole('article', { name: '荣誉奖项条目 1' }));
  fireEvent.click(entry.getByText('作品集成果'));
  fireEvent.click(entry.getByRole('button', { name: '手动管理成果' }));
  expect(screen.getByRole('checkbox', { name: '显示荣誉奖项' })).toBeChecked();
  expect(entry.getByLabelText('内容')).toHaveValue('共获奖项20项');
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  const saved = vi.mocked(resumeApi.save).mock.calls.at(-1)![1].sections.find(section => section.kind === 'awards')!;
  expect(saved.visible).toBe(true);
  expect(saved.items[0].presentationHighlights).toEqual([]);
});

it('restores previously unsaved highlight selections from a browser draft', async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.revision = 1;
  draft.sections.find(section => section.kind === 'awards')!.items = [{
    ...draft.sections[0].items[0], itemId: 'awards-1', facts: [], title: '荣誉奖项', details: '共获奖项20项',
    presentationHighlights: [{ id: 'total-1', type: 'award-total', label: '获奖总数', value: '20', unit: '项',
      selected: false, origin: 'user' }],
  }];
  const edited = structuredClone(draft);
  edited.sections.find(section => section.kind === 'awards')!.items[0].presentationHighlights![0].selected = true;
  const expiresAt = '2099-01-01T00:00:00Z';
  const delta = localDraft.makeLocalDelta(draft, edited, 'scope-a', 'resume-1', expiresAt);
  const readCache = vi.spyOn(localDraft, 'getLocalDelta').mockResolvedValueOnce(delta);
  try {
    vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt, cacheScope: 'scope-a' });
    render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
    fireEvent.click(await screen.findByRole('button', { name: '恢复本机修改' }));
    fireEvent.click(checklist().getByRole('button', { name: /荣誉奖项/ }));
    fireEvent.click(screen.getByRole('button', { name: '作品集成果' }));
    expect(screen.getByRole('checkbox', { name: '突出展示' })).toBeChecked();
    expect(screen.getByLabelText('预览')).toHaveTextContent('20项');
  } finally {
    readCache.mockRestore();
  }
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
  fireEvent.change(screen.getByRole('combobox', { name: /移动校园经历条目/ }), { target: { value: 'workExperience' } });
  fireEvent.click(checklist().getByRole('button', { name: /实习 \/ 工作经历/ }));
  fireEvent.click(screen.getByRole('button', { name: '作品集成果' }));
  expect(within(screen.getByRole('group', { name: /待核对/ })).getByText('服务人数 25人')).toBeVisible();
  expect(screen.queryByRole('checkbox', { name: '突出展示' })).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: /移动实习 \/ 工作经历条目/ }), { target: { value: 'campusExperience' } });
  fireEvent.click(checklist().getByRole('button', { name: /校园经历/ }));
  fireEvent.click(screen.getByRole('button', { name: '作品集成果' }));
  expect(screen.getByRole('checkbox', { name: '突出展示' })).not.toBeChecked();
  expect(screen.getByLabelText('数值')).toHaveValue('25');
});

it("edits supplement text, links and images on an entry", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1,
    expiresAt: "2026-12-09T00:00:00Z" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, draft) => ({ draft: { ...draft, revision: 2 },
    revision: 2, expiresAt: "2026-12-09T00:00:00Z" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const basicSection = (await screen.findByRole("heading", { name: "基本信息" })).closest("section")!;
  // 补充文字显示字数计数
  const supplementText = within(basicSection).getByLabelText(/补充说明/);
  fireEvent.change(supplementText, { target: { value: "主导开源项目" } });
  expect(within(basicSection).getByText("6/500")).toBeInTheDocument();
  // 相关链接：添加后可移除
  fireEvent.click(within(basicSection).getByRole("button", { name: "添加链接" }));
  fireEvent.change(within(basicSection).getByPlaceholderText(/相关链接/), { target: { value: "https://github.com/me" } });
  fireEvent.click(within(basicSection).getByRole("button", { name: "移除链接" }));
  expect(within(basicSection).queryByDisplayValue("https://github.com/me")).not.toBeInTheDocument();
  // 上传图片后显示缩略图与说明输入
  vi.mocked(resumeApi.uploadImage).mockResolvedValue({ imageId: "img_1" });
  fireEvent.change(within(basicSection).getByLabelText("上传图片"),
    { target: { files: [new File([new Uint8Array([1])], "shot.png", { type: "image/png" })] } });
  const thumbnail = await within(basicSection).findByRole("img", { name: /补充图片/ });
  expect(thumbnail).toHaveAttribute("src", "/api/resumes/resume-1/images/img_1");
  // 保存时补充内容进入草稿
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.some(([,saved])=>
    saved.sections[0].items[0].supplements?.images.some(image=>image.imageId==='img_1'))).toBe(true));
  const savedItem = vi.mocked(resumeApi.save).mock.calls.find(([,saved])=>
    saved.sections[0].items[0].supplements?.images.some(image=>image.imageId==='img_1'))![1].sections[0].items[0];
  expect(savedItem.supplements).toEqual({ text: "主导开源项目", links: [],
    images: [{ imageId: "img_1", caption: "" }] });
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
  fireEvent.change(screen.getByRole('textbox',{name:'标题'}),{target:{value:'待保存的人工修改'}});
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
  fireEvent.change(screen.getByRole('textbox',{name:'标题'}),{target:{value:'自动保存的新标题'}});
  await waitFor(()=>expect(vi.mocked(resumeApi.save)).toHaveBeenCalledTimes(1),{timeout:2000});
  expect(vi.mocked(resumeApi.save).mock.calls[0][1].sections[0].items[0].title).toBe('自动保存的新标题');
  expect(screen.getByRole('status')).toHaveTextContent(/草稿已于 \d{2}:\d{2} 自动保存/);
});

it('requires explicit review, preserves confidence and retains PDF', async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({draft:draftWithProjects(1,true) as never, revision:1,expiresAt:'2026-12-09T00:00:00Z'});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,draft)=>({draft,revision:1,expiresAt:''}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  await screen.findByRole('heading',{name:/确认进度/});
  fireEvent.click(screen.getByRole('button',{name:'确认并选择风格 →'}));
  expect(resumeApi.save).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button',{name:'✓ 已核对'}));
  expect(screen.getByRole('img',{name:'确认进度 10 / 10'})).toBeInTheDocument();
  expect(screen.getByText(/分类 42%/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(()=>expect(resumeApi.save).toHaveBeenCalled());
  expect(vi.mocked(resumeApi.save).mock.calls[0][1].sections[5].items[0]).toMatchObject({needsReview:false,confidence:0.42});
  expect(screen.getByTitle('原 PDF 预览')).toBeInTheDocument();
});
it('normalizes empty links but blocks a named link with no URL before PATCH', async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({draft:fixture as never, revision:1,expiresAt:''});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,draft)=>({draft,revision:1,expiresAt:''}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  fireEvent.click(await screen.findByRole('button',{name:'添加链接'}));
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(()=>expect(resumeApi.save).toHaveBeenCalledTimes(1));
  expect(vi.mocked(resumeApi.save).mock.calls[0][1].sections[0].items[0].supplements?.links).toEqual([]);
  fireEvent.click(screen.getByRole('button',{name:'添加链接'}));
  fireEvent.change(screen.getByLabelText('链接名称 1'),{target:{value:'作品'}});
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  expect(resumeApi.save).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('alert')).toHaveTextContent(/HTTP/);
});

it.each([
  ['basicInfo', '基本信息'], ['jobIntent', '求职意向'], ['selfEvaluation', '自我评价'],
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
  const entry = within(screen.getByRole('article', {name:`${label}条目 1`}));
  vi.useFakeTimers();
  try {
    fireEvent.click(entry.getByRole('button', {name:'添加链接'}));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(entry.getByLabelText('相关链接 1')).toHaveValue('');
    expect(entry.getByText('相关链接 1/5')).toBeInTheDocument();
    // Saving another field must not discard the link the author is about to fill.
    fireEvent.change(entry.getByLabelText('补充说明'), {target:{value:'待补充项目链接'}});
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

it('asks before hiding an unreviewed module and persists the explicit decision', async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({draft:draftWithProjects(1,true) as never,revision:1,expiresAt:''});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,draft)=>({draft,revision:1,expiresAt:''}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  fireEvent.click(await screen.findByRole('checkbox',{name:'显示项目经历'}));
  const dialog=screen.getByRole('dialog',{name:'隐藏待核对模块'});
  expect(screen.getByRole('img',{name:'确认进度 9 / 10'})).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button',{name:'确认隐藏'}));
  expect(screen.getByRole('img',{name:'确认进度 10 / 10'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(()=>expect(resumeApi.save).toHaveBeenCalled());
  expect(vi.mocked(resumeApi.save).mock.calls[0][1].sections[5]).toMatchObject({visible:false,items:[{needsReview:false,confidence:0.42}]});
});


it.each(['delete', 'move'])('handles a delayed upload after its entry is %s', async mode => {
  vi.mocked(resumeApi.read).mockResolvedValue({draft:draftWithProjects(1) as never,revision:1,expiresAt:''});
  let finishUpload!: (value:{imageId:string})=>void;
  vi.mocked(resumeApi.uploadImage).mockImplementation(()=>new Promise(resolve=>{finishUpload=resolve;}));
  render(<ResumeEditorPage params={Promise.resolve({resumeId:'resume-1'})}/>);
  fireEvent.click(await screen.findByRole('button',{name:/^✓ 项目经历$/}));
  fireEvent.change(screen.getByLabelText('上传图片'),{target:{files:[new File(['synthetic'],'test.png',{type:'image/png'})]}});
  await waitFor(()=>expect(resumeApi.uploadImage).toHaveBeenCalled());
  if(mode==='delete') {
    fireEvent.click(screen.getByRole('button',{name:'删除条目'}));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'确认删除'}));
  } else fireEvent.change(screen.getByRole('combobox',{name:'移动项目经历条目 1 到其他模块'}),{target:{value:'campusExperience'}});
  await act(async()=>{finishUpload({imageId:'late_image'});});
  if(mode==='delete') await waitFor(()=>expect(resumeApi.deleteImage).toHaveBeenCalledWith('resume-1','late_image'));
  else {
    fireEvent.click(checklist().getByRole('button',{name:/校园经历/}));
    expect(await screen.findByRole('img',{name:'补充图片 1'})).toHaveAttribute('src','/api/resumes/resume-1/images/late_image');
    expect(resumeApi.deleteImage).not.toHaveBeenCalled();
  }
});


it('offers recovery and deletion of images uploaded before an unsaved reload', async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({draft:fixture as never,revision:1,expiresAt:''});
  vi.mocked(resumeApi.save).mockImplementation(async (_id,draft)=>({draft,revision:1,expiresAt:''}));
  vi.mocked(resumeApi.pendingImages).mockResolvedValue({images:[
    {imageId:'recover1',itemId:fixture.sections[0].items[0].itemId,size:100,contentType:'image/png'},
    {imageId:'recover2',itemId:null,size:100,contentType:'image/png'}
  ]});
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  // 发现孤立图片不自动切页签；未保存计数显示在分区标题，页签只计已保存图片
  expect(await screen.findByRole("tab", { name: "作品图库" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "未保存图片" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "作品图库" }));
  const recovery = screen.getByRole("region", { name: "未保存图片" });
  expect(await within(recovery).findByRole("heading", { name: "未保存图片 (2)" })).toBeInTheDocument();
  fireEvent.click(within(recovery).getByRole('button',{name:'恢复图片 1'}));
  expect(await screen.findByRole('img',{name:'补充图片 1'})).toHaveAttribute('src','/api/resumes/resume-1/images/recover1');
  fireEvent.click(screen.getByRole('button',{name:'保存草稿'}));
  await waitFor(()=>expect(resumeApi.save).toHaveBeenCalled());
  expect(vi.mocked(resumeApi.save).mock.calls[0][1].sections[0].items[0].supplements?.images[0].imageId).toBe('recover1');
  fireEvent.click(screen.getByRole('button',{name:'移除图片'}));
  await waitFor(()=>expect(resumeApi.deleteImage).toHaveBeenCalledWith('resume-1','recover1'));
  await waitFor(()=>expect(document.querySelector('img[src$="recover1"]')).toBeNull());
  fireEvent.click(within(recovery).getByRole('button',{name:'删除未保存图片 1'}));
  await waitFor(()=>expect(resumeApi.deleteImage).toHaveBeenCalledWith('resume-1','recover2'));
});

it('shows an unchanged save result and opens empty or failed image management without version history', async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1, expiresAt: '' });
  vi.mocked(resumeApi.pendingImages).mockResolvedValueOnce({images:[]})
    .mockResolvedValueOnce({images:[]})
    .mockRejectedValueOnce(new Error('未保存图片读取失败。'));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: 'resume-1' })} />);
  const save = screen.getByRole('button', {name:'保存草稿'});
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  // 反馈文案与模块进度拼在同一条摘要里，用正则匹配
  expect(await screen.findByText(/草稿已保存，无待保存修改。/)).toBeInTheDocument();
  expect(resumeApi.save).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', {name:'版本历史'})).not.toBeInTheDocument();
  expect(resumeApi.versions).not.toHaveBeenCalled();
  const imagesTab = screen.getByRole("tab", { name: "作品图库" });
  expect(screen.getByRole("tab", { name: "PDF 原文" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(imagesTab);
  expect(await screen.findByRole("region", { name: "未保存图片" })).toHaveTextContent("暂无未保存图片。");
  fireEvent.click(imagesTab); // 再次点击即重试
  expect(await screen.findByRole("alert")).toHaveTextContent("未保存图片读取失败。");
  fireEvent.click(imagesTab);
  expect(await screen.findByText("暂无未保存图片。")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "PDF 原文" }));
  expect(screen.queryByRole("region", { name: "未保存图片" })).not.toBeInTheDocument();
});

it("swaps the source panel content in place when the source tabs change", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.pendingImages).mockResolvedValue({ images: [] });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const panel = await screen.findByRole("complementary", { name: "原 PDF 预览" });
  const pdfPanel = () => screen.getByTitle("原 PDF 预览").closest('[role="tabpanel"]');
  expect(pdfPanel()).not.toHaveAttribute("hidden");
  fireEvent.click(screen.getByRole("tab", { name: "作品图库" }));
  // 页签切换的是同一块原文面板：图片区渲染在面板内，而不是页面顶部
  expect(await within(panel).findByRole("region", { name: "未保存图片" })).toHaveTextContent("暂无未保存图片。");
  // PDF iframe 只隐藏不卸载，切回时不重新加载
  expect(pdfPanel()).toHaveAttribute("hidden");
  expect(screen.getByTitle("原 PDF 预览")).toHaveAttribute("src", "/api/resumes/resume-1/source");
  fireEvent.click(screen.getByRole("tab", { name: "PDF 原文" }));
  expect(screen.queryByRole("region", { name: "未保存图片" })).not.toBeInTheDocument();
  expect(pdfPanel()).not.toHaveAttribute("hidden");
});

it("jumps the PDF panel to an entry's source page from its excerpt header", async () => {
  const draft = draftWithProjects(1, false, ["block-1"]);
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.blocks).mockResolvedValue({ blocks: [{ blockId: "block-1", page: 3, readingOrder: 1, text: "Urban Commute Service" }] });
  vi.mocked(resumeApi.pendingImages).mockResolvedValue({ images: [
    { imageId: "recover1", itemId: draft.sections[0].items[0].itemId, size: 100, contentType: "image/png" }] });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^✓ 项目经历$/ }));
  const article = within(screen.getByRole("heading", { name: "项目经历" }).closest("section")!).getByRole("article");
  // editor.html .src-quote .from：标题带首页页码
  fireEvent.click(within(article).getByRole("button", { name: "原文对照 · PDF 第 3 页" }));
  expect(screen.getByTitle("原 PDF 预览")).toHaveAttribute("src", "/api/resumes/resume-1/source#page=3");
  expect(article).toHaveAttribute("data-active", "true");
  expect(within(article).queryByText("第 3 页")).not.toBeInTheDocument();
  // 从图片页签跳页时自动切回 PDF
  fireEvent.click(screen.getByRole("tab", { name: "作品图库" }));
  fireEvent.click(within(article).getByRole("button", { name: "原文对照 · PDF 第 3 页" }));
  expect(screen.getByRole("tab", { name: "PDF 原文" })).toHaveAttribute("aria-selected", "true");
  view.unmount();
});

it("summarises review progress and autosave time in the sticky confirm bar", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(1, true) as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, draft) => ({ draft: { ...draft, revision: 2 }, revision: 2, expiresAt: "" }));
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const bar = (await screen.findByRole("button", { name: "确认并选择风格 →" })).closest<HTMLElement>(".proof-actions")!;
  expect(bar).toHaveClass("proof-confirm-actions");
  // 底部栏在骨架态就已渲染（按钮 disabled），等草稿加载后摘要才出现
  expect(await within(bar).findByText("还有 1 个模块待确认")).toHaveAttribute("data-pending", "true");
  fireEvent.change(screen.getByRole("textbox", { name: "标题" }), { target: { value: "自动保存的新标题" } });
  await waitFor(() => expect(vi.mocked(resumeApi.save)).toHaveBeenCalledTimes(1));
  await within(bar).findByText(/草稿已于 \d{2}:\d{2} 自动保存/);
  // 待确认条目在默认折叠的项目经历里，先从清单展开再点「已核对」
  fireEvent.click(screen.getByRole("button", { name: /^1 项目经历 · 1 条待确认$/ }));
  fireEvent.click(screen.getByRole("button", { name: "✓ 已核对" }));
  expect(within(bar).getByText("✓ 10 / 10 模块已核对")).toBeInTheDocument();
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

it("shows a progress ring and per-module pending counts in the checklist", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(2, true) as never, revision: 1, expiresAt: "" });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  await screen.findByRole("heading", { name: /确认进度/ });
  const ring = screen.getByRole("img", { name: "确认进度 9 / 10" });
  expect(ring.style.getPropertyValue("--proof-progress")).toBe("90%");
  // 底部粘性栏摘要（Task 9）与清单头同文案，这里只钉清单头的副文案
  expect(screen.getByText("还有 1 个模块待确认", { selector: ".proof-microcopy" })).toBeInTheDocument();
  const projects = screen.getByRole("button", { name: /^1 项目经历 · 1 条待确认$/ });
  expect(within(projects).getByText("1")).toHaveAttribute("data-pending", "true");
  expect(within(screen.getByRole("button", { name: /^✓ 校园经历$/ })).getByText("✓")).toHaveAttribute("data-done", "true");
  view.unmount();
});

it("marks pending, reviewed and auto-recognized entries with distinct badges", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(2, true) as never, revision: 1, expiresAt: "" });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^1 项目经历 · 1 条待确认$/ }));
  const section = screen.getByRole("heading", { name: "项目经历" }).closest("section")!;
  const [first, second] = within(section).getAllByRole("article");
  expect(section).toHaveAttribute("data-pending", "true");
  // 模块徽标计数 = 待确认条数（与左侧清单一致），不是条目总数
  expect(within(section).getByText("待确认 1 条")).toHaveAttribute("data-state", "wait");
  expect(first).toHaveAttribute("data-state", "wait");
  expect(within(first).getByText("待确认")).toHaveAttribute("data-state", "wait");
  expect(within(second).getByText("已识别")).toHaveAttribute("data-state", "auto");
  fireEvent.click(within(first).getByRole("button", { name: "✓ 已核对" }));
  // 按钮消失后同名文字只剩徽标：低置信度且不再待确认 = 已核对
  expect(within(first).getByText("已核对")).toHaveAttribute("data-state", "ok");
  expect(within(section).getByText("已识别 2 条")).toHaveAttribute("data-state", "ok");
  expect(section).not.toHaveAttribute("data-pending");
  view.unmount();
});

it("hides entry badges inside a hidden module and for user-added entries", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draftWithProjects(1, true) as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, draft) => ({ draft, revision: 1, expiresAt: "" }));
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "显示项目经历" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "隐藏待核对模块" })).getByRole("button", { name: "确认隐藏" }));
  fireEvent.click(screen.getByRole("button", { name: /^✓ 项目经历$/ }));
  const section = screen.getByRole("heading", { name: "项目经历" }).closest("section")!;
  // 隐藏清掉了 needsReview 但置信度仍低：不得因此显示「已核对」绿标
  expect(section.querySelector(".proof-entry-badge")).toBeNull();
  fireEvent.click(within(section).getByRole("button", { name: "显示模块" }));
  expect(within(section).getByText("已核对")).toHaveAttribute("data-state", "ok");
  fireEvent.click(within(section).getByRole("button", { name: "添加项目经历" }));
  const [, added] = within(section).getAllByRole("article");
  expect(added.querySelector(".proof-entry-badge")).toBeNull();
  view.unmount();
});

// editor.html .entry：待确认条目里「✓ 已核对」是原文对照下方的主操作（primary 小号），「删除条目」是红字下划线链接
it("moves the review button below the source excerpt as a primary action and underlines delete", async () => {
  const draft = draftWithProjects(1, true, ["block-1"]);
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.blocks).mockResolvedValue({ blocks: [{ blockId: "block-1", page: 1, readingOrder: 1, text: "Urban Commute Service" }] });
  const view = render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("button", { name: /^1 项目经历 · 1 条待确认$/ }));
  const entry = screen.getByRole("article", { name: "项目经历条目 1" });
  const confirm = within(entry).getByRole("button", { name: "✓ 已核对" });
  expect(confirm).toHaveClass("proof-button--primary", "proof-button--sm");
  const source = within(entry).getByRole("button", { name: "原文对照 · PDF 第 1 页" }).closest<HTMLElement>(".proof-entry-source")!;
  expect(source.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(entry).getByRole("button", { name: "删除条目" })).toHaveClass("proof-danger-link");
  // 删除不再挤在条目头，头部只留序号、徽标与方块图标
  expect(within(entry.firstElementChild as HTMLElement).queryByRole("button", { name: "删除条目" })).not.toBeInTheDocument();
  view.unmount();
});

// editor.html .entry-top / .module-head .icon-btn：上移下移收起是 26px 方块图标按钮，条目头显示「条目 N」序号
it("uses square icon buttons for move controls and numbers each entry", async () => {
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
  expect(within(section).getByRole("button", { name: "模块下移" })).toHaveClass("proof-icon-btn");
  const collapse = within(section).getByRole("button", { name: "收起项目经历" });
  expect(collapse).toHaveClass("proof-icon-btn");
  expect(collapse).toHaveAttribute("aria-expanded", "true");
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
  expect(bar.getByRole("link", { name: "← 返回上传" })).toHaveAttribute("href", "/upload");
  const save = bar.getByRole("button", { name: "保存草稿" });
  expect(save).toHaveClass("proof-button--sm");
  expect(bar.getByRole("button", { name: "重新解析原 PDF" })).toHaveClass("proof-button--sm");
  expect(screen.queryByRole("button", { name: "对无文字页尝试本机 OCR" })).not.toBeInTheDocument();
  expect(document.querySelector(".proof-status-row")).toBeNull();
  const summary = screen.getByRole("status");
  expect(summary).toHaveClass("proof-confirm-summary");
  expect(summary).toHaveTextContent(/还有 1 个模块待确认/);
  expect(summary).toHaveTextContent(/草稿已保存|草稿已于 \d{2}:\d{2} 自动保存/);
  // 顶栏的保存按钮仍走原保存流程：未改动时给出「无待保存修改」反馈
  fireEvent.click(save);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/草稿已保存/));
  view.unmount();
});

it("reorders supplement images from the entry row and saves the new order immediately", async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections[0].items[0].supplements = { text: "", links: [],
    images: [{ imageId: "img_1", caption: "" }, { imageId: "img_2", caption: "" }] };
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: "" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const entry = (await screen.findByRole("heading", { name: "基本信息" })).closest("section")!;
  const row = (index: number) => within(entry).getByRole("img", { name: `补充图片 ${index}` }).closest<HTMLElement>(".proof-supplement-image")!;
  expect(within(row(1)).getByRole("button", { name: "上移图片 1" })).toBeDisabled();
  expect(within(row(2)).getByRole("button", { name: "下移图片 2" })).toBeDisabled();
  fireEvent.click(within(row(2)).getByRole("button", { name: "上移图片 2" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.some(([, saved]) =>
    saved.sections[0].items[0].supplements?.images.map(image => image.imageId).join() === "img_2,img_1")).toBe(true));
  const saved = vi.mocked(resumeApi.save).mock.calls.find(([, saved]) =>
    saved.sections[0].items[0].supplements?.images[0].imageId === "img_2")![1].sections[0].items[0];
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
  fireEvent.click(within(entry).getByRole("button", { name: "上移图片 2" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.some(([, saved]) =>
    saved.sections.find(s => s.kind === "projects")!.items[0].supplements?.images[0].imageId === "shared")).toBe(true));
  const saved = vi.mocked(resumeApi.save).mock.calls.find(([, saved]) =>
    saved.sections.find(s => s.kind === "projects")!.items[0].supplements?.images[0].imageId === "shared")![1];
  const items = saved.sections.find(s => s.kind === "projects")!.items;
  expect(items[0].supplements?.images.map(image => image.imageId)).toEqual(["shared", "only-first"]);
  expect(items[1].supplements?.images.map(image => image.imageId)).toEqual(["shared", "only-second"]);
});

it("shows image upload validation errors next to the entry images and clears them on success", async () => {
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: fixture as never, revision: 1, expiresAt: "" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const basic = (await screen.findByRole("heading", { name: "基本信息" })).closest("section")!;
  const oversized = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
  fireEvent.change(within(basic).getByLabelText("上传图片"), { target: { files: [oversized] } });
  expect(await within(basic).findByRole("alert")).toHaveTextContent("每张图片不超过 5MB。");
  expect(resumeApi.uploadImage).not.toHaveBeenCalled();
  vi.mocked(resumeApi.uploadImage).mockResolvedValue({ imageId: "img_1" });
  fireEvent.change(within(basic).getByLabelText("上传图片"), { target: { files: [new File([new Uint8Array([1])], "ok.png", { type: "image/png" })] } });
  await within(basic).findByRole("img", { name: /补充图片/ });
  expect(within(basic).queryByRole("alert")).not.toBeInTheDocument();
});

it("focuses the image upload input from the entry header", async () => {
  const draft = normalizeResumeDraft(fixture);
  draft.sections[0].items[0].supplements = { text: "", links: [], images: [] };
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: "" });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  const basic = (await screen.findByRole("heading", { name: "基本信息" })).closest("section")!;
  fireEvent.click(within(basic).getByRole("button", { name: "+ 图片" }));
  expect(within(basic).getByLabelText("上传图片")).toHaveFocus();
});

it("lists saved images in the gallery tab, promotes one to the lead and deletes another", async () => {
  const draft = normalizeResumeDraft(fixture);
  const item = draft.sections[0].items[0];
  item.supplements = { text: "", links: [], images: [{ imageId: "lead", caption: "第一张的说明" }, { imageId: "second", caption: "" }] };
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: "" }));
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("tab", { name: "作品图库 (2)" }));
  const gallery = screen.getByRole("region", { name: "作品图库" });
  expect(within(gallery).getAllByRole("img")).toHaveLength(2);
  expect(gallery.querySelector("article[data-first]")).not.toBeNull();
  expect(within(within(gallery).getAllByRole("article")[0]).getByRole("button", { name: "设为首图" })).toBeDisabled();
  fireEvent.click(within(within(gallery).getAllByRole("article")[1]).getByRole("button", { name: "设为首图" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.some(([, saved]) =>
    saved.sections[0].items[0].supplements?.images[0].imageId === "second")).toBe(true));
  fireEvent.click(within(within(gallery).getAllByRole("article")[0]).getByRole("button", { name: "删除图片" }));
  await waitFor(() => expect(resumeApi.deleteImage).toHaveBeenCalledWith("resume-1", "second"));
  await waitFor(() => expect(screen.getByRole("tab", { name: "作品图库 (1)" })).toBeInTheDocument());
  expect(screen.getByRole("region", { name: "作品图库" })).toHaveTextContent("第一张的说明");
});

it("locates an entry from the gallery without leaving the tab and appends recovered images after the lead", async () => {
  const draft = draftWithProjects(1);
  const target = draft.sections.find(s => s.kind === "projects")!.items[0];
  Object.assign(target, { supplements: { text: "", links: [], images: [{ imageId: "lead", caption: "" }] } });
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  vi.mocked(resumeApi.save).mockImplementation(async (_id, next) => ({ draft: next, revision: 2, expiresAt: "" }));
  vi.mocked(resumeApi.pendingImages).mockResolvedValue({ images: [{ imageId: "orphan", itemId: target.itemId, size: 100, contentType: "image/png" }] });
  render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
  fireEvent.click(await screen.findByRole("tab", { name: "作品图库 (1)" }));
  fireEvent.click(within(screen.getByRole("region", { name: "作品图库" })).getByRole("button", { name: "定位到条目" }));
  expect(screen.getByRole("article", { name: "项目经历条目 1" })).toHaveAttribute("data-active", "true");
  expect(screen.getByRole("tab", { name: "作品图库 (1)" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(within(screen.getByRole("region", { name: "未保存图片" })).getByRole("button", { name: "恢复图片 1" }));
  await waitFor(() => expect(vi.mocked(resumeApi.save).mock.calls.some(([, saved]) =>
    saved.sections.find(s => s.kind === "projects")!.items[0].supplements?.images.map(image => image.imageId).join() === "lead,orphan")).toBe(true));
});

it("scrolls to the located entry only after its folded module has rendered it", async () => {
  const draft = draftWithProjects(1);
  const target = draft.sections.find(s => s.kind === "projects")!.items[0];
  Object.assign(target, { supplements: { text: "", links: [], images: [{ imageId: "lead", caption: "" }] } });
  vi.mocked(resumeApi.read).mockResolvedValue({ draft: draft as never, revision: 1, expiresAt: "" });
  // 项目经历默认折叠（初始展开的是基本信息），条目此刻不在 DOM 里：同步 querySelector 查不到，
  // 滚动必须等 React 把模块展开、条目渲染之后再做。jsdom 没有 scrollIntoView，这里记下每次调用的目标元素
  const scrollIntoView = vi.fn();
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
  try {
    render(<ResumeEditorPage params={Promise.resolve({ resumeId: "resume-1" })} />);
    fireEvent.click(await screen.findByRole("tab", { name: "作品图库 (1)" }));
    expect(screen.queryByRole("article", { name: "项目经历条目 1" })).toBeNull();
    fireEvent.click(within(screen.getByRole("region", { name: "作品图库" })).getByRole("button", { name: "定位到条目" }));
    const located = () => scrollIntoView.mock.instances.some(el => el instanceof Element
      && el.matches(`.proof-confirm-entry[data-item-id="${target.itemId}"]`));
    await waitFor(() => expect(located()).toBe(true));
    expect(scrollIntoView.mock.calls.at(-1)?.[0]).toEqual({ block: "center" });
  } finally {
    if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  }
});

it("wraps the content of an untouched agent entry in the AI suggestion card", async () => {
  const entry = await openFirstProject(draftWithSource());
  expect(within(entry).getByText("AI 建议")).toBeInTheDocument();
  expect(within(entry).getByRole("button", { name: "接受建议" })).toBeInTheDocument();
  expect(within(entry).getByRole("button", { name: "保留原文" })).toBeInTheDocument();
  expect(within(entry).getByLabelText("内容")).toHaveValue("描述");
  expect(within(entry).queryByText(/内容已确认|已改用原文/)).toBeNull();
  expect(within(entry).queryByRole("button", { name: "撤销" })).toBeNull();
});

it("keeps the content and marks it confirmed when the suggestion is accepted", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "接受建议" }));
  expect(within(entry).getByText("✓ 内容已确认")).toBeInTheDocument();
  expect(within(entry).queryByRole("button", { name: "接受建议" })).toBeNull();
  expect(within(entry).getByRole("button", { name: "改用原文" })).toBeInTheDocument();
  expect(within(entry).getByLabelText("内容")).toHaveValue("描述");
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject()).toMatchObject({ details: "描述", sourceText: SOURCE, editedFields: ["details"] });
});

it("fills the content with the source text when the author keeps the source", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "保留原文" }));
  expect(within(entry).getByLabelText("内容")).toHaveValue(SOURCE);
  expect(within(entry).getByText("✓ 已改用原文，作品集将直接展示这段内容")).toBeInTheDocument();
  expect(within(entry).queryByRole("button", { name: "改用原文" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject()).toMatchObject({ details: SOURCE, sourceText: SOURCE, editedFields: ["details"] });
});

it("shows the card as confirmed once the content is edited by hand", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.change(within(entry).getByLabelText("内容"), { target: { value: "手改后的要点" } });
  expect(within(entry).getByText("✓ 内容已确认")).toBeInTheDocument();
  expect(within(entry).queryByRole("button", { name: "保留原文" })).toBeNull();
});

it("hides the card on basic info even with source text", async () => {
  const draft = draftWithSource();
  Object.assign(draft.sections[0].items[0], { sourceText: "张三 13800000000" });
  await openFirstProject(draft);
  fireEvent.click(checklist().getByRole("button", { name: /基本信息/ }));
  const basic = screen.getByRole("article", { name: "基本信息条目 1" });
  expect(within(basic).queryByText("AI 建议")).toBeNull();
  expect(within(basic).queryByRole("button", { name: "接受建议" })).toBeNull();
});

it("hides the card on entries the author added", async () => {
  const entry = await openFirstProject(draftWithSource({ origin: "user" }));
  expect(within(entry).queryByText("AI 建议")).toBeNull();
  expect(within(entry).queryByRole("button", { name: "接受建议" })).toBeNull();
  expect(within(entry).getByLabelText("内容")).toHaveValue("描述");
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
  expect(within(entry).getByLabelText("内容")).toHaveValue(lengthy);
});

it("restores the AI summary and drops the mark when keeping the source is undone", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "保留原文" }));
  fireEvent.click(within(entry).getByRole("button", { name: "撤销" }));
  expect(within(entry).getByLabelText("内容")).toHaveValue("描述");
  expect(within(entry).getByRole("button", { name: "接受建议" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(resumeApi.save).toHaveBeenCalled());
  expect(savedProject()).toMatchObject({ details: "描述", sourceText: SOURCE, editedFields: [] });
});

it("returns to a confirmed entry after undoing a later switch to the source", async () => {
  const entry = await openFirstProject(draftWithSource());
  fireEvent.click(within(entry).getByRole("button", { name: "接受建议" }));
  fireEvent.change(within(entry).getByLabelText("内容"), { target: { value: "确认时改过的要点" } });
  fireEvent.click(within(entry).getByRole("button", { name: "改用原文" }));
  expect(within(entry).getByLabelText("内容")).toHaveValue(SOURCE);
  fireEvent.click(within(entry).getByRole("button", { name: "撤销" }));
  expect(within(entry).getByLabelText("内容")).toHaveValue("确认时改过的要点");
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
  fireEvent.change(within(entry).getByLabelText("内容"), { target: { value: "在原文基础上清理过的内容" } });
  expect(within(entry).getByText("✓ 内容已确认")).toBeInTheDocument();
  // 最初的撤销点已被这一次改用原文覆盖：撤销恢复的是清理过的内容，不是最初的 AI 整理
  fireEvent.click(within(entry).getByRole("button", { name: "改用原文" }));
  fireEvent.click(within(entry).getByRole("button", { name: "撤销" }));
  expect(within(entry).getByLabelText("内容")).toHaveValue("在原文基础上清理过的内容");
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

// jsdom 挂在 window 上的虚拟控制台（私有）：只用到接手 jsdomError 所需的三个方法
type VirtualConsole = {
  listeners(event: string): ((error: Error) => void)[];
  removeAllListeners(event: string): unknown;
  on(event: string, listener: (error: Error) => void): unknown;
};

it("lets the author continue to style while suggestions are undecided", async () => {
  // jsdom 的 location.assign 无法替身（实例上不可重定义），导航只会在虚拟控制台报「未实现」。
  // 临时接手 jsdomError：既确认页面确实发起了跳转，也不让这条消息漏进测试输出
  const virtualConsole = (window as unknown as { _virtualConsole: VirtualConsole })._virtualConsole;
  const forwarded = virtualConsole.listeners("jsdomError");
  virtualConsole.removeAllListeners("jsdomError");
  const jsdomErrors: string[] = [];
  virtualConsole.on("jsdomError", (error) => jsdomErrors.push(error.message));
  try {
    // 草稿无改动时 flush 不发请求，所以先改一个无关字段再确认。
    // 改过的草稿须是 v2 形状（服务端落盘的都是 v2）：v1 形状带上 editedFields 过不了确认时的投影校验
    const entry = await openFirstProject(normalizeResumeDraft(draftWithSource()));
    const confirm = screen.getByRole("button", { name: "确认并选择风格 →" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.change(within(entry).getByLabelText("标题"), { target: { value: "改过的项目标题" } });
    expect(within(entry).getByRole("button", { name: "保留原文" })).toBeInTheDocument();
    vi.mocked(resumeApi.save).mockClear();
    fireEvent.click(confirm);
    await waitFor(() => expect(resumeApi.save).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("请先完成待核对条目。")).toBeNull();
    await waitFor(() => expect(jsdomErrors.join("\n")).toMatch(/navigation/));
  } finally {
    virtualConsole.removeAllListeners("jsdomError");
    for (const listener of forwarded) virtualConsole.on("jsdomError", listener);
  }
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
