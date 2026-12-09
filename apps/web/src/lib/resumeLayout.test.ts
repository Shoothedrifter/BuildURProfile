import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { materializeResumeSource, type ResumeLayoutV1, type ResumeParsePlanV2 } from "../../../../packages/contracts/src/resume-layout.ts";
import { planFromLayout } from "./resumeLayout";

type Line = [text: string, x: number, y: number, width: number, size?: number, page?: number];
function layout(lines: Line[], rules: number[][] = []): ResumeLayoutV1 {
  const pageCount = Math.max(...lines.map(row => row[5] ?? 1));
  return {
    version: "resume-layout-v1", extractionVersion: "canonical-layout-v1", fileId: "test",
    documentHash: "a".repeat(64), sourceRevision: "b".repeat(64), uploadedAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-01-31T00:00:00Z", pageCount, pages: Array.from({ length: pageCount }, (_, i) => ({ page: i + 1, width: 600, height: 850 })),
    spans: lines.map(([text, x, y, w, size = 12, page = 1], i) => ({
      spanId: "s" + i, page, bbox: [x, y, x + w, y + size], fontSize: size,
      bold: size >= 16, text, sourceType: "pdf", ocrConfidence: null
    })), rules: rules.map(bbox => ({ page: 1, bbox }))
  };
}
function contents(l: ResumeLayoutV1, p: ResumeParsePlanV2, kind: string) {
  return p.anchors.filter(a => a.kind === kind).map(a => a.sourceRefs.map(r =>
    Array.from(l.spans.find(s => s.spanId === r.spanId)!.text).slice(r.start, r.end).join("")).join(""));
}
const table = () => layout([
  ["个人信息", 30, 95, 100, 18], ["姓 名：", 30, 130, 45], ["𠮷", 85, 130, 12], ["宁", 98, 130, 12],
  ["邮箱：", 310, 130, 40], ["123", 354, 130, 20], ["@example.test", 375, 130, 100],
  ["性别：女", 30, 170, 65], ["电话：138-0000-0000", 310, 170, 150],
  ["籍贯：上海", 30, 210, 80], ["年龄：22", 310, 210, 65], ["教育背景", 30, 250, 100, 18],
  ["院校：样例大学", 30, 280, 150], ["专业：物理学", 310, 280, 100], ["GPA 3.5", 30, 310, 70],
  ["课程：数学、物理与实验", 30, 340, 540], ["科研经历", 30, 400, 100, 18],
  ["光学研究项目", 30, 440, 140], ["2023.03 - 2023.08", 395, 440, 155], ["• 负责光学实验", 30, 470, 180],
  ["材料研究项目", 30, 520, 140], ["2024.03 - 2024.08", 395, 520, 155], ["• 负责材料实验", 30, 550, 180],
], [[30, 119, 570, 119], [30, 274, 570, 274]]);
const sidebar = () => layout([
  ["𠮷宁", 30, 42, 70, 29], ["Ji Ning", 103, 49, 70], ["项目经历", 240, 90, 100, 18],
  ["2024.03-06：数据平台", 240, 146, 295], ["邮箱", 30, 180, 50],
  ["• 搭建数据服务", 240, 181, 200], ["123@example.test", 30, 205, 150],
  ["电话：13800000000", 30, 253, 150], ["2024.08-10：图像检索", 240, 250, 290],
  ["• 负责接口", 240, 282, 200], ["• 验证接口", 240, 310, 200], ["籍贯：上海", 30, 330, 100],
  ["综合素质", 240, 365, 100, 18], ["组织活动", 240, 400, 100],
  ["本页补充说明见下页。", 100, 465, 405],
  ["荣誉奖项", 30, 520, 90, 18], ["• 2023 一等奖", 30, 560, 180], ["• 2024 二等奖", 310, 560, 180]
], [[240, 115, 575, 115], [30, 505, 575, 505]]);
it("keeps a tabular header local, joins adjacent value spans and groups schools and dated research", () => {
  const l = table(), p = planFromLayout(l);
  expect(Object.fromEntries(p.identityFields.map(f => [f.key, f.value]))).toEqual({ name: "𠮷宁", email: "123@example.test", phone: "138-0000-0000" });
  expect(p.identityFields.find(f => f.key === "name")!.sourceRefs).toEqual([{ spanId: "s2", start: 0, end: 1 }, { spanId: "s3", start: 0, end: 1 }]);
  expect(contents(l, p, "education")).toEqual(["院校：样例大学专业：物理学GPA 3.5课程：数学、物理与实验"]);
  expect(contents(l, p, "projects")).toEqual(["光学研究项目2023.03 - 2023.08• 负责光学实验", "材料研究项目2024.03 - 2024.08• 负责材料实验"]);
});
it("keeps both sidebar flows independent, stops them at a spanning paragraph and splits parallel awards", () => {
  const l = sidebar(), p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["2024.03-06：数据平台• 搭建数据服务", "2024.08-10：图像检索• 负责接口• 验证接口"]);
  expect(contents(l, p, "other").join("")).toContain("综合素质组织活动");
  expect(contents(l, p, "other")).toContain("本页补充说明见下页。");
  expect(contents(l, p, "awards")).toEqual(["• 2023 一等奖", "• 2024 二等奖"]);
  expect(p.identityFields.map(f => f.value).sort()).toEqual(["123@example.test", "13800000000", "𠮷宁"].sort());
});
it.each([table, sidebar])("is invariant under input order, scaling and translation", factory => {
  const l = factory(), changed = structuredClone(l);
  changed.spans.reverse();
  for (const s of [...changed.spans, ...changed.rules]) s.bbox = s.bbox.map((v, i) => v * 1.4 + (i % 2 ? 31 : 50));
  for (const s of changed.spans) s.fontSize *= 1.4;
  for (const p of changed.pages) { p.height = p.height * 1.4 + 100; p.width = p.width * 1.4 + 75; }
  expect(planFromLayout(changed)).toEqual(planFromLayout(l));
});
it("preserves ambiguous and unsupported identity privately and valid non-BMP value offsets", () => {
  const l = layout([["个人信息", 20, 20, 110, 20], ["姓名：𠮷南", 20, 60, 80], ["姓名：张华", 20, 85, 80],
  ["邮箱：a\u{1FAE8}@example.test", 20, 110, 220], ["艺术探索", 20, 145, 105, 20], ["制作海报。", 20, 180, 120]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(p.anchors.filter(a => a.kind === "basicInfo").every(a => a.needsReview)).toBe(true);
  expect(contents(l, p, "basicInfo").join("")).toContain("a\u{1FAE8}@example.test");
  expect(contents(l, p, "other").join("")).toEqual("艺术探索制作海报。");
});
it("continues across pages, retains repeated prose, and proves exact overlay duplicates", () => {
  const l = layout([["项目经历", 30, 50, 130, 20], ["系统建设 2023.01-2023.12", 30, 90, 260],
  ["• 负责接口", 30, 130, 120], ["• 负责接口", 30, 130, 120], ["• 负责接口", 30, 90, 120, 12, 2],
  ["竞赛经历", 30, 140, 110, 20, 2], ["2024 年获竞赛一等奖", 30, 180, 180, 12, 2]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["系统建设 2023.01-2023.12• 负责接口• 负责接口"]);
  expect(p.nonContentRefs.filter(r => r.reason === "duplicate")).toHaveLength(1);
  expect(p.identityFields).toEqual([]);
  expect(contents(l, p, "awards")).toEqual(["2024 年获竞赛一等奖"]);
  const py = process.env.PYTHON ?? resolve(existsSync("apps/agent/.venv/bin/python") ? "apps/agent/.venv/bin/python" : "apps/agent/.venv/Scripts/python.exe");
  const python = spawnSync(py, ["-c", [
    "import json,sys", "from buildurprofile_agent.layout_contracts import materialize_source",
    "l,p=json.load(sys.stdin)", "print(materialize_source(l,p).model_dump_json())"
  ].join("\n")], { input: JSON.stringify([l, p]), encoding: "utf8", env: { ...process.env, PYTHONPATH: resolve("apps/agent/src") } });
  expect(python.status, python.stderr).toBe(0);
  expect(JSON.parse(python.stdout)).toEqual(materializeResumeSource(l, p));
});
it("separates standalone contact tokens without joining the phone into the local part", () => {
  const l = layout([["个人信息", 30, 45, 120, 18], ["138-0000-0000 | 13812345678@example. test", 30, 90, 380],
  ["教育背景", 30, 150, 100, 18], ["例大学 本科", 30, 190, 130]]);
  const p = planFromLayout(l);
  expect(Object.fromEntries(p.identityFields.map(f => [f.key, f.value]))).toEqual({ email: "13812345678@example.test", phone: "138-0000-0000" });
  expect(contents(l, p, "basicInfo").join("")).toBe(l.spans[1].text);
});
it("keeps contact-looking project prose in its item and never promotes embedded addresses", () => {
  const l = layout([["项目经历", 30, 45, 120, 18], ["接口平台 2023.03-2023.08", 30, 90, 300],
  ["• 为 user@example.test 配置通知。", 30, 120, 340]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(contents(l, p, "projects")[0]).toContain("配置通知");
});
it("treats document titles and verified page counters as headings across a continuation", () => {
  const l = layout([["个人简历", 40, 20, 120, 18], ["工作经历", 40, 70, 120, 18], ["样例公司 2023.04-2023.07", 40, 110, 280],
  ["第 1 页 / 共 2 页", 250, 808, 100], ["个人简历", 40, 20, 120, 18, 2], ["• 负责服务测试", 40, 80, 250, 12, 2],
  ["第 2 页 / 共 2 页", 250, 808, 100, 12, 2]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "workExperience")).toEqual(["样例公司 2023.04-2023.07• 负责服务测试"]);
  expect(p.nonContentRefs.filter(r => r.reason === "heading")).toHaveLength(5);
});
it("uses a known label when the value is an adjacent separately positioned span without punctuation", () => {
  const l = layout([["个人信息", 30, 40, 100, 18], ["姓名", 30, 90, 30], ["𠮷影", 64, 90, 32],
  ["电子邮箱", 250, 90, 60], ["123@example.test", 314, 90, 125]]);
  const p = planFromLayout(l);
  expect(p.identityFields.map(f => f.value).sort()).toEqual(["123@example.test", "𠮷影"].sort());
});
it.each([78, 135])("reads a prominent colonless name label with its English value at x=%i", valueX => {
  const l = layout([["个人信息", 30, 20, 100], ["姓名", 30, 55, 45, 20], ["Jane Doe", valueX, 55, 100, 20],
  ["邮箱：jane@example.test", 30, 100, 180], ["教育背景", 30, 140, 100], ["示例大学", 30, 165, 110], ["专业：物理", 30, 190, 110]]);
  const p = planFromLayout(l);
  expect(p.identityFields.find(f => f.key === "name")).toMatchObject({
    label: "姓名", value: "Jane Doe", sourceRefs: [{ spanId: "s2", start: 0, end: 8 }]
  });
  expect(p.identityFields.find(f => f.key === "email")?.value).toBe("jane@example.test");
});
it("retains a prominent colonless name as an explicit candidate when another explicit name conflicts", () => {
  const l = layout([["个人信息", 30, 20, 100], ["姓名", 30, 55, 45, 20], ["Jane Doe", 78, 55, 100, 20],
  ["姓名：林青", 30, 100, 110], ["教育背景", 30, 140, 100], ["示例大学", 30, 165, 110]]);
  const p = planFromLayout(l);
  expect(p.identityFields.some(f => f.key === "name")).toBe(false);
  for (const spanId of ["s2", "s3"]) {
    expect(p.anchors.find(a => a.sourceRefs.some(r => r.spanId === spanId))).toMatchObject({ kind: "basicInfo", needsReview: true });
  }
});
it("keeps a result of the same research project attached to its process", () => {
  const l = layout([["科研竞赛", 30, 45, 120, 18], ["实验系统 2023.03-2023.08", 30, 90, 310],
  ["• 负责实验设计", 30, 135, 200], ["成果：获得一等奖", 30, 170, 200]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["实验系统 2023.03-2023.08• 负责实验设计成果：获得一等奖"]);
});
it("does not turn a prominent introductory heading into an identity from typography alone", () => {
  const l = layout([["未来计划", 30, 40, 150, 36], ["继续学习数字设计。", 30, 100, 220], ["教育经历", 30, 160, 120, 18],
  ["样例大学", 30, 220, 100]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(contents(l, p, "other").join("")).toContain("未来计划继续学习数字设计。");
});
it("keeps a nearby bilingual name and separately spaced contact label in an actual sidebar", () => {
  const l = sidebar();
  l.spans[1].bbox = [145, 49, 190, 61]; // transliteration uses a separate cell in the same identity row
  l.spans[4].text = "姓 名"; l.spans[6].text = "𠮷宁";
  const p = planFromLayout(l);
  expect(p.identityFields.find(f => f.key === "name")?.value).toBe("𠮷宁");
  expect(contents(l, p, "basicInfo").join("")).toContain("Ji Ning");
  expect(p.anchors.find(a => a.sourceRefs.some(r => r.spanId === "s6"))?.kind).toBe("basicInfo");
});
it("separates a new school when the row has a right aligned date, preserving wrapped course rows", () => {
  const l = layout([["教育背景", 30, 40, 100, 18], ["第一大学", 30, 90, 120], ["2019.09 - 2023.06", 360, 90, 195],
  ["课程：数学", 30, 120, 120], ["第二大学", 30, 180, 120], ["2023.09 - 2025.06", 360, 180, 195], ["课程：化学", 30, 210, 120]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "education")).toEqual(["第一大学2019.09 - 2023.06课程：数学", "第二大学2023.09 - 2025.06课程：化学"]);
});
it("handles an undated title with a trailing role even when the project title is bold", () => {
  const l = layout([["项目经历", 30, 40, 100, 18], ["采集工具（开发负责人）", 30, 80, 290, 18], ["• 负责接口调试", 30, 110, 220],
  ["测试平台（队长）", 30, 160, 270, 18], ["• 编写测试", 30, 195, 100]]);
  expect(contents(l, planFromLayout(l), "projects")).toEqual(["采集工具（开发负责人）• 负责接口调试", "测试平台（队长）• 编写测试"]);
});
it("locates the occupied column edges below indented headings and keeps bold responsibility subtitles", () => {
  const l = sidebar();
  l.spans[2].bbox = [269, 90, 350, 108];
  l.spans[12].bbox = [269, 365, 350, 383];
  l.spans.push({ ...l.spans[2], spanId: "responsibilities", text: "项目职责", bbox: [240, 211, 335, 229] });
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["2024.03-06：数据平台• 搭建数据服务项目职责", "2024.08-10：图像检索• 负责接口• 验证接口"]);
});
it("keeps parenthetical examples in their project and uses neighboring title/date lines for boundaries", () => {
  const l = layout([["项目经验", 30, 40, 120, 18], ["测量工具", 30, 95, 100], ["2023.03 - 2023.08", 30, 112, 200],
  ["分析性能变化（例如网络延迟、并发请求）", 30, 145, 360], ["查询工具", 30, 195, 100],
  ["2024.03 - 2024.08", 30, 212, 200], ["• 完成开发。", 30, 250, 150]]);
  expect(contents(l, planFromLayout(l), "projects")).toEqual([
    "测量工具2023.03 - 2023.08分析性能变化（例如网络延迟、并发请求）", "查询工具2024.03 - 2024.08• 完成开发。"]);
});
it("keeps a headed region when an icon and an unrelated private field share its heading row", () => {
  const l = layout([["电话：13800000000", 30, 90, 150], ["◆", 240, 90, 15], ["项目经历", 260, 90, 110, 18],
  ["数据服务 2023.03 - 2023.08", 240, 135, 300], ["• 实现检索。", 240, 170, 180]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["数据服务 2023.03 - 2023.08• 实现检索。"]);
  expect(p.nonContentRefs).toContainEqual({ spanId: "s1", start: 0, end: 1, reason: "decoration" });
  expect(p.identityFields[0].key).toBe("phone");
});
it("does not separate distant dates and markers from their respective parallel award titles", () => {
  const l = layout([["荣誉奖项", 30, 60, 120, 18], ["•", 30, 110, 8], ["2023", 43, 110, 40], ["创新一等奖", 119, 110, 105],
  ["•", 310, 110, 8], ["2024", 324, 110, 40], ["实训金奖", 400, 110, 105]]);
  expect(contents(l, planFromLayout(l), "awards")).toEqual(["•2023创新一等奖", "•2024实训金奖"]);
});
it("orders and splits inline labeled ranges even when a non-BMP value precedes another field", () => {
  const l = layout([["个人信息", 30, 60, 120, 18], ["姓名：𠮷青 电话：13800000000 邮箱：test@example.test", 30, 110, 500]]);
  const p = planFromLayout(l);
  expect(p.identityFields.find(f => f.key === "phone")!.sourceRefs).toEqual([{ spanId: "s1", start: 9, end: 20 }]);
  expect(contents(l, p, "basicInfo").join("")).toBe(l.spans[1].text);
});
it.each([" | ", "｜", " ", "；", ", "])("reads a centered name above inline metadata and contacts separated by %s", separator => {
  const contacts = ["年龄：23", "电话：(+86) 138-0000-0000", "邮箱：sample@example.test"].join(separator);
  const l = layout([["林晓宁", 270, 40, 60, 20], ["个人作品集", 35, 70, 70],
  [contacts, 180, 70, 375, 9], ["教育背景", 30, 100, 100], ["样例大学 本科", 30, 130, 180],
  ["项目经历", 30, 180, 100], ["通知系统 2024.03-2024.06", 30, 210, 270],
  ["• 为 teammate@example.test 配置通知。", 30, 240, 350]]);
  const p = planFromLayout(l);
  expect(Object.fromEntries(p.identityFields.map(f => [f.key, f.value]))).toEqual({
    name: "林晓宁", phone: "(+86) 138-0000-0000", email: "sample@example.test"
  });
  for (const f of p.identityFields) {
    const owner = p.anchors.find(a => f.sourceRefs.every(r => a.sourceRefs.some(o => o.spanId === r.spanId && o.start <= r.start && o.end >= r.end)));
    expect(owner).toMatchObject({ kind: "basicInfo", needsReview: false });
    expect(f.sourceRefs.map(r => Array.from(l.spans.find(s => s.spanId === r.spanId)!.text).slice(r.start, r.end).join("")).join("")).toBe(f.value);
  }
  expect(contents(l, p, "other").join("")).toBe("个人作品集");
  expect(contents(l, p, "education")).toEqual(["样例大学 本科"]);
  expect(contents(l, p, "projects")[0]).toContain("teammate@example.test");
  expect(contents(l, p, "basicInfo").join("")).toBe("林晓宁" + contacts);
});
it.each(["电话：(+86) 138-0000-0000", "邮箱：sample@example.test"])("corroborates a name with one inline contact after metadata (%s)", contact => {
  const l = layout([["林晓宁", 270, 40, 60, 20], ["年龄：23 | " + contact, 150, 70, 400, 9],
  ["教育背景", 30, 100, 100], ["样例大学 本科", 30, 130, 180]]);
  const p = planFromLayout(l);
  expect(p.identityFields.map(f => f.key)).toEqual(["name", contact.startsWith("邮箱") ? "email" : "phone"]);
  expect(contents(l, p, "other")).toEqual([]);
});
it("keeps inline project contacts in their source item without publishing identity", () => {
  const l = layout([["项目经历", 30, 40, 110], ["通知系统 2024.03-2024.06", 30, 70, 300],
  ["姓名：林晓宁 | 电话：(+86) 138-0000-0000 | 邮箱：sample@example.test", 30, 100, 530]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(contents(l, p, "projects")[0]).toContain(l.spans[2].text);
  expect(contents(l, p, "basicInfo")).toEqual([]);
});
it("retains conflicting inline identities privately without hiding independently valid contacts", () => {
  const l = layout([["个人信息", 30, 40, 110], ["姓名：𠮷宁 | 邮箱：one@example.test", 30, 70, 360],
  ["姓名：林晓宁 | 电话：(+86) 138-0000-0000 | 邮箱：two@example.test", 30, 100, 530]]);
  const p = planFromLayout(l);
  expect(p.identityFields.map(f => f.key)).toEqual(["phone"]);
  expect(contents(l, p, "other")).toEqual([]);
  expect(contents(l, p, "basicInfo").join("")).toBe(l.spans[1].text + l.spans[2].text);
});
it("preserves scalar offsets across split inline values and separator spans", () => {
  const l = layout([["个人信息", 30, 40, 110], ["姓名：𠮷", 30, 70, 45], ["宁 | 电话：", 75, 70, 70],
  ["(+86) 138-0000-0000", 145, 70, 150], [" | 邮箱：sample@example.test", 295, 70, 250]]);
  const p = planFromLayout(l);
  expect(p.identityFields.find(f => f.key === "name")).toMatchObject({ value: "𠮷宁", sourceRefs: [
    { spanId: "s1", start: 3, end: 4 }, { spanId: "s2", start: 0, end: 1 }
  ] });
  expect(p.identityFields.find(f => f.key === "phone")?.value).toBe("(+86) 138-0000-0000");
  expect(contents(l, p, "basicInfo").join("")).toBe(l.spans.slice(1).map(s => s.text).join(""));
  const py = process.env.PYTHON ?? resolve(existsSync("apps/agent/.venv/bin/python") ? "apps/agent/.venv/bin/python" : "apps/agent/.venv/Scripts/python.exe");
  const python = spawnSync(py, ["-c", [
    "import json,sys", "from buildurprofile_agent.layout_contracts import validate_layout_plan,identity_facts",
    "l,p=json.load(sys.stdin)", "p=validate_layout_plan(l,p)", "print(json.dumps(identity_facts(p),ensure_ascii=False))"
  ].join("\n")], { input: JSON.stringify([l, p]), encoding: "utf8", env: { ...process.env, PYTHONPATH: resolve("apps/agent/src") } });
  expect(python.status, python.stderr).toBe(0);
  expect(JSON.parse(python.stdout)).toEqual(p.identityFields.map(f => ({ key: f.key, label: f.label, value: f.value, included: false })));
});
it("reads an unlabeled phone with a parenthesized country code beside an email", () => {
  const l = layout([["个人信息", 30, 40, 110], ["(+86) 138-0000-0000 | sample@example.test", 30, 70, 450]]);
  const p = planFromLayout(l);
  expect(Object.fromEntries(p.identityFields.map(f => [f.key, f.value]))).toEqual({ phone: "(+86) 138-0000-0000", email: "sample@example.test" });
});
it.each(["电话：12+345", "邮箱：bad@example.test\uFEFF", "电话：(+86) abc"])("does not use malformed inline contact %s to corroborate a display name", contact => {
  const l = layout([["林晓宁", 270, 40, 60, 20], ["年龄：23 | " + contact, 150, 70, 400, 9],
  ["教育背景", 30, 100, 100], ["样例大学 本科", 30, 130, 180]]);
  expect(planFromLayout(l).identityFields).toEqual([]);
});
it("starts a second research record with a standalone date after a past dated record", () => {
  const l = layout([["科研经历", 30, 45, 105, 18], ["光学项目 2023.03-2023.06", 30, 90, 295], ["• 组织光学实验", 30, 125, 280],
  ["2024.03 - 2024.06", 30, 185, 200], ["• 负责采集数据", 30, 212, 280], ["• 完成分析", 30, 240, 280]]);
  expect(contents(l, planFromLayout(l), "projects")).toEqual(["光学项目 2023.03-2023.06• 组织光学实验", "2024.03 - 2024.06• 负责采集数据• 完成分析"]);
});
it("keeps a bilingual major courses region with education", () => {
  const l = layout([["个人信息", 30, 45, 100, 18], ["年龄：22", 30, 90, 100], ["主修课程 MAJOR COURSES", 30, 160, 200, 18],
  ["高等数学", 30, 200, 90], ["统计分析", 30, 235, 90]]);
  expect(contents(l, planFromLayout(l), "education")).toEqual(["高等数学统计分析"]);
});
it("does not drop a forbidden format character from the ends of a labeled identity", () => {
  const l = layout([["个人信息", 30, 45, 110, 18], ["邮箱：\uFEFFdemo@example.test", 30, 80, 210]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(p.anchors.find(a => a.kind === "basicInfo")?.needsReview).toBe(true);
});
it("keeps an unsupported unlabeled address in private identity review", () => {
  const l = layout([["demo\u{1FAE8}@example.test", 30, 40, 200], ["教育背景", 30, 85, 100, 18], ["样例大学", 30, 120, 130]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(p.anchors.find(a => a.sourceRefs.some(r => r.spanId === "s0"))).toMatchObject({ kind: "basicInfo", needsReview: true });
});
it("keeps only independently valid identity fields when an email expands beyond the draft limit", () => {
  const email = "\uFB03".repeat(700) + "@example.test";
  const l = layout([["个人信息", 30, 45, 110, 18], ["邮箱：" + email, 30, 80, 540], ["电话：13800000000", 30, 110, 145]]);
  const p = planFromLayout(l);
  expect(p.identityFields.map(f => [f.key, f.value])).toEqual([["phone", "13800000000"]]);
  expect(p.anchors.find(a => a.sourceRefs.some(r => r.spanId === "s1"))).toMatchObject({ kind: "basicInfo", needsReview: true });
  expect(contents(l, p, "basicInfo")).toContain("邮箱：" + email);
});
it.each(["qa@example.test", "13800000000"])("keeps a project's recipient and address together without publishing an owner field (%s)", contact => {
  const l = layout([["项目经历", 30, 40, 120], ["接口测试 2023.03-2023.06", 30, 70, 310],
  ["测试收件人", 30, 100, 90], [contact, 170, 100, 140]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(contents(l, p, "projects")).toEqual(["接口测试 2023.03-2023.06测试收件人" + contact]);
});
it("retains a bilingual research heading without treating translated typography as an identity signal", () => {
  const l = layout([["研究方向", 30, 40, 110, 28], ["Research Interests", 150, 47, 160, 12],
  ["机器视觉与物理测量", 30, 90, 250], ["探索图像识别", 30, 130, 220]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(contents(l, p, "other").join("")).toContain("研究方向Research Interests");
});
it.each([12, 18])("retains an inline English course value next to its Chinese label at %i pt", size => {
  const l = layout([["教育背景", 30, 40, 110], ["样例大学 本科", 30, 70, 190],
  ["主修课程", 30, 100, 70, size], ["Python", 106, 100, 45, size]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "education").join("")).toContain("Python");
  expect(p.nonContentRefs.some(r => r.spanId === "s3")).toBe(false);
});
it.each(["- ", "• ", "▪ ", "◦ "])("associates a standalone date with the following role title after a %s responsibility", marker => {
  const l = layout([["项目经历", 30, 40, 100], ["甲平台 2023.03-2023.06", 30, 70, 280],
  [marker + "负责甲平台前端", 30, 100, 200], ["2024.03-2024.06", 30, 124, 150],
  ["乙平台（负责人）", 30, 148, 155], [marker + "负责乙平台导入", 30, 170, 200]]);
  expect(contents(l, planFromLayout(l), "projects")).toEqual([
    "甲平台 2023.03-2023.06" + marker + "负责甲平台前端", "2024.03-2024.06乙平台（负责人）" + marker + "负责乙平台导入"]);
});
it("associates a neighboring role title with a following date and preserves its source order", () => {
  const l = layout([["项目经历", 30, 40, 100], ["甲平台 2023.03-2023.06", 30, 70, 280],
  ["▪ 负责甲平台前端", 30, 100, 200], ["乙平台（负责人）", 30, 124, 155],
  ["2024.03-2024.06", 30, 148, 150], ["▪ 负责乙平台导入", 30, 170, 200]]);
  expect(contents(l, planFromLayout(l), "projects")).toEqual([
    "甲平台 2023.03-2023.06▪ 负责甲平台前端", "乙平台（负责人）2024.03-2024.06▪ 负责乙平台导入"]);
});
it.each([0, 20])("separates a short labeled contact sidebar beside a main heading with %i point indent", indent => {
  const l = layout([["项目经历", 240 + indent, 40, 100], ["邮箱：owner@example.test", 30, 80, 173],
  ["甲平台 2024.01-2024.06", 240, 80, 260], ["电话：13800000000", 30, 120, 155], ["• 负责接口", 240, 120, 220]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["甲平台 2024.01-2024.06• 负责接口"]);
  expect(Object.fromEntries(p.identityFields.map(f => [f.key, f.value]))).toEqual({ email: "owner@example.test", phone: "13800000000" });
});
it("keeps a single detached contact private for review when column persistence is uncertain", () => {
  const l = layout([["项目经历", 240, 40, 110], ["邮箱", 30, 80, 28], ["qa@example.test", 90, 80, 113],
  ["甲平台 2024.01-2024.06", 240, 80, 260], ["• 负责接口", 240, 120, 220]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["甲平台 2024.01-2024.06• 负责接口"]);
  expect(p.identityFields).toEqual([]);
  expect(p.anchors.find(a => a.sourceRefs.some(r => r.spanId === "s2"))).toMatchObject({ kind: "basicInfo", needsReview: true });
});
it.each(["个人信息", "基本信息"])("requires a real contact or name value even after a %s heading", heading => {
  const l = layout([[heading, 30, 10, 145], ["研究方向", 30, 40, 100, 28], ["Research Interests", 135, 47, 125],
  ["机器视觉与物理测量", 30, 90, 260], ["探索图像识别", 30, 120, 230]]);
  const p = planFromLayout(l);
  expect(p.identityFields).toEqual([]);
  expect(p.anchors.flatMap(a => a.sourceRefs).map(r => r.spanId)).toEqual(["s1", "s2", "s3", "s4"]);
});
it("does not use an empty identity label as corroboration for a bilingual heading", () => {
  const l = layout([["个人信息", 30, 10, 145], ["研究方向", 30, 40, 100, 28], ["Research Interests", 135, 47, 125],
  ["邮箱：", 30, 90, 55], ["教育背景", 30, 125, 100], ["样例大学", 30, 155, 160]]);
  expect(planFromLayout(l).identityFields).toEqual([]);
});
it("uses an independent contact cell on the same personal header row to corroborate a prominent name", () => {
  const l = layout([["𠮷青", 30, 35, 70, 28], ["邮箱：demo@example.test", 200, 44, 190],
  ["教育背景", 30, 80, 115], ["样例大学", 30, 115, 160]]);
  const p = planFromLayout(l);
  expect(Object.fromEntries(p.identityFields.map(f => [f.key, f.value]))).toEqual({ name: "𠮷青", email: "demo@example.test" });
});
it("corroborates a bilingual name through the next personal heading with actual contact fields farther down its sidebar", () => {
  const l = layout([["林青雨", 30, 40, 77, 28], ["Lin Qingyu", 110, 48, 82],
  ["项目经历", 240, 55, 100, 18], ["甲平台 2023.01-2023.06", 240, 90, 300],
  ["个人信息", 30, 135, 110, 18], ["年龄：22", 30, 176, 75], ["籍贯：上海", 30, 199, 92],
  ["性别：女", 30, 222, 75], ["国籍：中国", 30, 235, 95], ["民族：汉族", 30, 248, 95], ["电子邮箱：lin@example.test", 30, 260, 175], ["电话：13800000000", 30, 292, 155],
  ["• 测试接口", 240, 190, 220], ["乙平台 2024.01-2024.03", 240, 245, 300], ["• 收集反馈", 240, 285, 220]]);
  const p = planFromLayout(l);
  expect(Object.fromEntries(p.identityFields.map(f => [f.key, f.value]))).toEqual({ name: "林青雨", email: "lin@example.test", phone: "13800000000" });
  expect(contents(l, p, "projects")).toEqual(["甲平台 2023.01-2023.06• 测试接口", "乙平台 2024.01-2024.03• 收集反馈"]);
});
it("preserves a name when several private metadata rows lead to the personal heading and contact value", () => {
  const l = layout([["林青雨", 30, 35, 80, 28], ["Lin Qingyu", 115, 43, 90],
  ["年龄：22", 30, 90, 80], ["性别：女", 30, 115, 80], ["籍贯：上海", 30, 140, 120], ["国籍：中国", 30, 165, 120],
  ["个人信息", 30, 220, 120, 18], ["民族：汉族", 30, 265, 110], ["所在地：上海", 30, 290, 110],
  ["出生年月：2000年", 30, 315, 125], ["邮箱：lin@example.test", 30, 380, 185], ["教育背景", 30, 445, 115, 18]]);
  expect(planFromLayout(l).identityFields.find(f => f.key === "name")?.value).toBe("林青雨");
});
it("stops metadata-region corroboration at ordinary module headings", () => {
  const l = layout([["个人信息", 30, 20, 150, 18], ["研究方向", 30, 65, 125, 28], ["Research Interests", 165, 72, 140],
  ["项目经验", 30, 150, 110, 18], ["测试服务 2024.03-2024.06", 30, 193, 270], ["测试收件人", 30, 230, 80], ["qa@example.test", 165, 230, 130]]);
  expect(planFromLayout(l).identityFields).toEqual([]);
});
it.each(["lin@example.test", "姓名：林青雨"])("does not treat a translated research heading after %s as a person", preceding => {
  const l = layout([[preceding, 30, 20, 190], ["研究方向", 30, 65, 100, 28], ["Research Interests", 135, 72, 125],
  ["研究分子结构", 30, 120, 200], ["开展实验分析", 30, 150, 220]]);
  const p = planFromLayout(l);
  expect(p.identityFields.find(f => f.key === "name")?.value).toBe(preceding.startsWith("姓名") ? "林青雨" : undefined);
  expect(p.anchors.flatMap(a => a.sourceRefs).some(r => r.spanId === "s2")).toBe(true);
});
it("preserves a verified explicit name when a plausible but different romanized name is nearby", () => {
  const l = layout([["姓名：林青雨", 30, 20, 135], ["韩宛林", 30, 65, 100, 28], ["Han Wanlin", 135, 72, 125],
  ["研究分子结构", 30, 120, 200], ["开展实验分析", 30, 150, 220]]);
  const p = planFromLayout(l);
  expect(p.identityFields.find(f => f.key === "name")?.value).toBe("林青雨");
  expect(p.anchors.find(a => a.sourceRefs.some(r => r.spanId === "s1"))?.needsReview).toBe(true);
});
it.each([["韩宛林", "Han Wanlin"], ["林青", "Lin Qing"]])("supports the romanized personal name %s", (han, latin) => {
  const l = layout([["lin@example.test", 30, 20, 190], [han, 30, 65, 100, 28], [latin, 135, 72, 125], ["状态：在读", 30, 120, 160]]);
  expect(planFromLayout(l).identityFields.find(f => f.key === "name")?.value).toBe(han);
});
it("retains two conflicting explicit names for review even with a matching display name", () => {
  const l = layout([["姓名：林青", 30, 20, 145], ["姓名：张宁", 30, 40, 145], ["林青", 30, 85, 100, 28], ["Lin Qing", 135, 92, 125]]);
  const p = planFromLayout(l);
  expect(p.identityFields.some(f => f.key === "name")).toBe(false);
  expect(p.anchors.filter(a => a.sourceRefs.some(r => r.spanId === "s0" || r.spanId === "s1")).every(a => a.needsReview)).toBe(true);
});
it("requires the romanized surname to agree even if every word could be pinyin", () => {
  const l = layout([["lin@example.test", 30, 20, 190], ["韩宛林", 30, 65, 100, 28], ["Lin Wanlin", 135, 72, 125], ["研究记录", 30, 140, 150]]);
  expect(planFromLayout(l).identityFields.some(f => f.key === "name")).toBe(false);
});
it("handles a romanized surname joined to a given name within a PDF text run", () => {
  const l = layout([["lin@example.test", 30, 20, 175], ["韩宛林", 30, 65, 115, 28], ["HANWANLIN", 150, 72, 110], ["情况说明", 30, 125, 120]]);
  expect(planFromLayout(l).identityFields.find(f => f.key === "name")?.value).toBe("韩宛林");
});
it("does not infer a research heading when the translation wraps onto a separate line", () => {
  const l = layout([["lin@example.test", 30, 20, 175], ["研究方向", 30, 65, 110, 28], ["Research Interests", 30, 101, 125], ["开展研究。", 30, 160, 120]]);
  expect(planFromLayout(l).identityFields.some(f => f.key === "name")).toBe(false);
});

it.each([
  ["邮箱：test@example.test", "email", "test@example.test"],
  ["test@example.test", "email", "test@example.test"],
  ["13800000000", "phone", "13800000000"]
])("keeps repeated author headers with %s private without breaking the project continuation", (contact, key, value) => {
  const l = layout([["姓名：林青", 30, 20, 100], [contact, 30, 50, 190],
    ["项目经历", 30, 100, 120], ["2024.01-2024.08 城市交通平台", 30, 140, 235], ["• 搭建检索服务", 30, 180, 180],
    ["姓名：林青", 30, 20, 100, 12, 2], [contact, 30, 50, 190, 12, 2],
    ["• 性能分析", 30, 100, 180, 12, 2]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["2024.01-2024.08 城市交通平台• 搭建检索服务• 性能分析"]);
  expect(contents(l, p, "basicInfo")).toEqual(["姓名：林青", contact, "姓名：林青", contact]);
  expect(p.identityFields.map(f => [f.key, f.value])).toEqual([["name", "林青"], [key, value]]);
  expect(p.nonContentRefs.some(r => r.reason === "duplicate")).toBe(false);
});

it("keeps a repeated author header private when multiple fields share a line", () => {
  const header = "姓名：林青 邮箱：test@example.test";
  const l = layout([[header, 30, 20, 225], ["项目经历", 30, 70, 120], ["城市交通平台 2024.01-2024.08", 30, 110, 235],
    [header, 30, 20, 225, 12, 2], ["• 性能分析", 30, 100, 180, 12, 2]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["城市交通平台 2024.01-2024.08• 性能分析"]);
  expect(contents(l, p, "basicInfo").join("")).toBe(header + header);
});

it.each(["left", "right"])("keeps a short %s contact sidebar out of ordinary formatter input", side => {
  const body = side === "right" ? 25 : 240, contacts = side === "right" ? 385 : 25;
  const l = layout([["项目经历", body, 30, 100], ["2024.01-2024.08 城市交通平台", body, 70, 235],
    ["• 搭建检索服务", body, 100, 200], ["测试收件人 qa@example.test", body, 130, 225],
    ["• 交付客户端", body, 160, 200], ["姓名：林青", contacts, 70, 100],
    ["电话：13800000000", contacts, 100, 150], ["邮箱：test@example.test", contacts, 130, 185]]);
  const p = planFromLayout(l);
  const source = materializeResumeSource(l, p);
  const ordinary = p.anchors.filter(a => a.kind !== "basicInfo").flatMap(a => a.sourceRefs);
  const input = source.blocks.filter(b => b.sourceRefs.some(ref => ordinary.some(r => r.spanId === ref.spanId)))
    .map(b => b.text).join(" ");
  expect(input).toContain("测试收件人 qa@example.test");
  expect(input).not.toMatch(/林青|13800000000|test@example\.test/u);
  expect(contents(l, p, "projects")).toEqual(["2024.01-2024.08 城市交通平台• 搭建检索服务测试收件人 qa@example.test• 交付客户端"]);
  for (const field of p.identityFields) {
    expect(p.anchors.find(a => a.sourceRefs.some(r => r.spanId === field.sourceRefs[0].spanId))?.kind).toBe("basicInfo");
  }
  expect(Object.fromEntries(p.identityFields.map(f => [f.key, f.value]))).toEqual({name: "林青", email: "test@example.test", phone: "13800000000"});
});

it("keeps a right-aligned project date below a two-column identity table", () => {
  const l = layout([["个人信息", 25, 20, 100],
    ["姓名：林青", 25, 52, 100], ["电话：13800000000", 385, 52, 155],
    ["籍贯：上海", 25, 80, 100], ["邮箱：test@example.test", 385, 80, 185],
    ["项目经历", 25, 150, 100], ["交通检索平台（负责人）", 25, 185, 240],
    ["2024.01-2024.08", 385, 185, 145], ["• 交付客户端", 25, 215, 155]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "projects")).toEqual(["交通检索平台（负责人）2024.01-2024.08• 交付客户端"]);
  expect(contents(l, p, "other")).toEqual([]);
  expect(p.identityFields.map(f => f.key)).toEqual(["name", "email", "phone"]);
});

it("keeps an unstyled unknown heading and its evidence in a separate review item", () => {
  const l = layout([["教育背景", 30, 20, 100], ["示例大学 本科", 30, 50, 135], ["志愿经历", 30, 110, 100],
    ["在社区服务中心协助组织读书会。", 30, 140, 245]]);
  const p = planFromLayout(l);
  expect(contents(l, p, "education")).toEqual(["示例大学 本科"]);
  expect(contents(l, p, "other")).toEqual(["志愿经历在社区服务中心协助组织读书会。"]);
  expect(p.anchors.find(a => a.kind === "other")?.needsReview).toBe(true);
});
