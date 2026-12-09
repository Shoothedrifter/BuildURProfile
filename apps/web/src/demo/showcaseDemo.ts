import type { DesignConfigV4, ResumeContent, ResumeFact, StructuredResumeV3, TemplateId } from "../../../../packages/contracts/src/config";
import { resumeDisplayContent } from "../../../../packages/contracts/src/resume-v2.mjs";
import { templateToConfig } from "../../../../packages/skills/src/mapping";
import sampleResume from "./sampleResume.json";

export const demoTemplates: readonly { id: TemplateId; name: string; background: string; foreground: string }[] = [
  { id: "cyber-creator-v1", name: "赛博科技", background: "#152337", foreground: "#d6e9ff" },
  { id: "pixel-world-v1", name: "像素世界风", background: "#091d22", foreground: "#d3ff9c" },
  { id: "warm-macaron-v1", name: "暖调马卡龙", background: "#FED2BC", foreground: "#4A3840" }
];

// 样例配图是仓库内置的抽象插图：按条目的 imageId 解析成静态文件地址
const sampleImages: Record<string, string> = {
  "sample-route": "/sample/route.svg",
  "sample-flow": "/sample/flow.svg",
  "sample-board": "/sample/board.svg",
  "sample-notes": "/sample/notes.svg"
};

/** 样例页的图片解析器：样例配图走内置插图，其余沿用真实作品的会话资产地址。 */
export function resolveSampleImage(imageId: string): string {
  return sampleImages[imageId] ?? `/api/showcase-media/${encodeURIComponent(imageId)}`;
}

type Section = StructuredResumeV3["sections"][number];
type Entry = Section["items"][number];

function fact(key: string, label: string, value: string): ResumeFact {
  return { key, label, value };
}

function item(itemId: string, title: string, details = "", facts: readonly ResumeFact[] = [],
  supplement: { text?: string; links?: { label: string; url: string }[]; images?: { imageId: string; caption: string }[] } = {}): Entry {
  return { itemId, order: 0, title, details, facts,
    supplement: { text: supplement.text ?? "", links: supplement.links ?? [], images: supplement.images ?? [] } };
}

// 虚构人物林予安的合成简历：三个模板共用同一份内容，人物、项目与联系方式均为示例
const entries: Record<Exclude<Section["kind"], "jobIntent">, Entry[]> = {
  basicInfo: [item("demo-identity", "", "", [fact("name", "姓名", "林予安"), fact("email", "邮箱", "lin@example.test"), fact("phone", "电话", "138 0000 0000")])],
  selfEvaluation: [item("demo-intro", "自我评价", "习惯先把问题拆清楚，再用研究和原型验证。关注数字产品中的信息层次，也在意每一次细微交互。\n用设计，让复杂变简单。")],
  education: [
    item("demo-degree", "合成艺术大学 · 视觉传达设计", "关注交互系统与信息设计。\n主修：信息架构、用户研究、设计心理学、交互原型。",
      [fact("dateRange", "在校时间", "2020.09 — 2024.06"), fact("gpa", "GPA", "3.8 / 4.0"), fact("degree", "学历", "艺术学本科")],
      { text: "参与跨学科设计实验，探索信息可视化与公共服务的结合。", images: [{ imageId: "sample-flow", caption: "交互设计课程 · 流程与结构" }] }),
    item("demo-exchange", "合成大学 · 交换学习", "跨文化设计工作坊与公共空间研究。",
      [fact("dateRange", "在校时间", "2023.02 — 2023.07")],
      { text: "在跨文化设计工作坊中整理公共空间观察记录，并与交换团队交流研究结论。", images: [{ imageId: "sample-notes", caption: "交换学习 · 观察与讨论记录" }] })
  ],
  workExperience: [
    item("demo-work", "出行服务团队 · 体验设计师", "参与需求梳理与原型验证，优化通勤信息的阅读体验。\n协作建设组件库，完善可访问性与设计规范。",
      [fact("dateRange", "任职时间", "2024.07 — 至今")],
      { text: "以可用性测试建立持续迭代机制，让每次调整都能被验证。",
        images: [{ imageId: "sample-flow", caption: "服务流程" }, { imageId: "sample-board", caption: "组件与规范" }, { imageId: "sample-notes", caption: "团队工作坊" }] })
  ],
  projects: [
    item("demo-commute", "城市通勤服务", "项目背景：换乘信息分散，通勤者难以比较不同路线。\n设计过程：通过站点访谈与换乘任务测试，梳理信息层级。\n交付：用户旅程与路线比较交互原型。",
      [fact("dateRange", "项目时间", "2025.03 — 2025.08"), fact("projectRole", "项目角色", "用户研究 / 交互设计")],
      { text: "围绕三类典型场景构建任务流程，关注首次使用时的信息负担。",
        images: [{ imageId: "sample-route", caption: "路线比较 · 原型" }, { imageId: "sample-flow", caption: "城市通勤 · 设计概览" }] }),
    item("demo-library", "无障碍阅读组件库", "项目背景：线上阅读界面字号偏小、对比度不足，长文阅读容易疲劳。\n设计过程：与低视力读者对谈，梳理对比度、焦点顺序与字号规范。\n交付：可访问性设计规范与 12 个组件原型。",
      [fact("dateRange", "项目时间", "2024.10 — 2025.02"), fact("projectRole", "项目角色", "交互设计 / 设计规范")],
      { text: "把规范写成可直接复用的组件说明，与开发共同验收。", images: [{ imageId: "sample-board", caption: "组件与规范" }] })
  ],
  // 荣誉奖项按原顺序进入像素模板的档案柜：级别只认明写的字样，最后一条不注明级别，用来演示「其他」筛选
  awards: [
    item("demo-award-national", "全国高校信息设计竞赛", "公共导向信息设计作品获评二等奖：为地铁换乘指引完成一套图示系统。",
      [fact("year", "年份", "2023"), fact("level", "级别", "国家级二等奖")],
      { text: "获奖材料按项目背景、导向图示与最终展示整理，记录作品从调研到定稿的过程。",
        links: [{ label: "获奖材料（示例）", url: "https://example.com/?sample=award-national" }],
        images: [{ imageId: "sample-board", caption: "信息设计竞赛 · 合成作品展示" }] }),
    item("demo-award-province", "省级高校设计作品展", "信息架构课程作业入选省级高校设计作品展。",
      [fact("year", "年份", "2022"), fact("level", "级别", "省级优秀作品")],
      { text: "围绕课程作品的研究问题、信息结构与展示反馈完成参展记录。", images: [{ imageId: "sample-flow", caption: "省级作品展 · 信息结构示意" }] }),
    item("demo-award", "校园创意设计奖", "公共服务信息设计作品入选年度校园展。",
      [fact("year", "年份", "2024"), fact("level", "级别", "校级一等奖")],
      { text: "以校园公共服务为主题，整理创意草图、评审建议与最终呈现。", images: [{ imageId: "sample-notes", caption: "校园创意奖 · 过程记录" }] }),
    item("demo-award-thon", "校园设计马拉松", "48 小时团队协作，为社区公共空间设计导视方案，获「最具潜力奖」。",
      [fact("year", "年份", "2024"), fact("organizer", "主办方", "校设计协会")],
      { text: "记录 48 小时团队分工、社区场景梳理和导视方案讨论，保留协作过程。", images: [{ imageId: "sample-route", caption: "设计马拉松 · 场景与路径示意" }] })
  ],
  campusExperience: [item("demo-campus", "设计协会 · 工作坊组织者", "组织跨专业创意工作坊，协作筹划社团作品展。", [],
    { text: "按活动策划、现场组织与作品汇总整理社团记录，展示个人分工与协作过程。",
      images: [{ imageId: "sample-notes", caption: "工作坊" }, { imageId: "sample-flow", caption: "年度作品展" }] })],
  // 技能一条一格：像素模板的工具箱、赛博的鼓面与马卡龙的卡片都按条目展示
  skills: [
    item("demo-skill-research", "用户研究", "半结构化访谈 / 可用性测试 / 问卷设计", [fact("methods", "常用方法", "访谈提纲、任务测试、亲和图")],
      { text: "使用访谈提纲和任务记录组织研究材料，再通过亲和图归纳发现，形成可追溯的设计依据。",
        links: [{ label: "研究材料清单（示例）", url: "https://example.com/?sample=skill-research" }],
        images: [{ imageId: "sample-notes", caption: "用户研究 · 访谈与归纳记录" }] }),
    item("demo-skill-structure", "信息架构", "内容梳理 / 任务流程 / 站点地图", [fact("outputs", "常用产出", "用户旅程图、流程图、信息层级")],
      { text: "结合典型任务整理页面层级与信息流，检查路径是否清晰、关键内容是否容易找到。", images: [{ imageId: "sample-flow", caption: "信息架构 · 任务流程" }] }),
    item("demo-skill-prototype", "交互原型", "纸面线框 / 可交互原型 / 可用性走查", [fact("tools", "工具", "Figma")],
      { text: "从低保真线框推进到可交互原型，用任务走查记录交互问题与迭代决策。", images: [{ imageId: "sample-route", caption: "交互原型 · 路线比较示例" }] }),
    item("demo-skill-visual", "视觉与动效", "界面视觉 / 版式与色彩 / 轻量动效", [fact("tools", "工具", "Illustrator / After Effects")],
      { text: "整理版式、色彩与组件状态，保持视觉语言一致，并用轻量动效表达反馈。", images: [{ imageId: "sample-board", caption: "视觉设计 · 组件与规范" }] }),
    item("demo-skill-data", "数据与验证", "问卷统计 / 数据看板阅读 / A/B 测试基础", [fact("outputs", "常用产出", "可用性测试报告、问卷分析")],
      { text: "把问卷和任务测试结果整理为可比较的记录，用数据支持体验调整。", images: [{ imageId: "sample-route", caption: "数据与验证 · 路径比较" }] }),
    item("demo-skill-access", "可访问性与协作", "对比度与焦点规范 / 设计规范 / 与开发共同验收", [fact("standard", "参考标准", "WCAG 2.2 AA 基础检查")],
      { text: "在设计交付中记录对比度、焦点顺序和组件状态，与开发共同检查实际效果。", images: [{ imageId: "sample-board", caption: "可访问性 · 交付检查示例" }] })
  ],
  other: [item("demo-other", "持续记录与观察", "在日常生活中收集设计线索，记录产品思考与阅读笔记。", [],
    { text: "用观察记录与阅读笔记积累设计问题，定期整理成主题清单。",
      links: [{ label: "观察笔记（示例）", url: "https://example.com/?sample=other-notes" }],
      images: [{ imageId: "sample-notes", caption: "日常观察 · 合成笔记示意" }] })]
};

// 除身份与求职意向外的模块：简历合同的固定顺序决定它们在页面上的先后
const moduleOrder: Exclude<Section["kind"], "basicInfo" | "jobIntent">[] = ["selfEvaluation", "education", "workExperience", "projects", "awards", "campusExperience", "skills", "other"];

/** Use the same source content and template mapping as the real Showcase renderers. */
export function createDemoShowcaseConfig(templateId: TemplateId): DesignConfigV4 {
  const sections: Section[] = [
    { kind: "basicInfo", order: 0, items: entries.basicInfo },
    { kind: "jobIntent", order: 1, items: [item("demo-role", "", "", [fact("targetRole", "目标岗位", "产品体验设计师 / 交互设计")])] },
    ...moduleOrder.map((kind, index) => ({ kind, order: index + 2, items: entries[kind] }))
  ];
  const resume: StructuredResumeV3 = { version: "resume-v3", sections };
  const content = resumeDisplayContent(resume) as ResumeContent;
  const base = templateToConfig(templateId, "ui-ux-designer");

  return {
    ...base,
    publicResume: sampleResume,
    content: { ...content, profile: { ...content.profile, intro: "用设计，让复杂变简单。" }, resume }
  };
}
