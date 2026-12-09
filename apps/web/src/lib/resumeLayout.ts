import {
  validateResumeLayout, validateResumeParsePlanV2,
  type LayoutRef, type LayoutSpan, type LayoutAnchor, type IdentityField,
  type ResumeParsePlanV2
} from "../../../../packages/contracts/src/resume-layout.ts";
import {
  normalizeEvidence, removeWhitespace, decorationOnly, comparableEmail, lowercaseEmail
} from "../../../../packages/contracts/src/resume-unicode.ts";
import {
  basicLabels, sectionNames, compactProjectDate, dateAtStart, dateAtEnd, dateOnly,
  skillHeading, bulletStart, campusRoleLine
} from "./resume.ts";

type Kind = LayoutAnchor["kind"];
type Section = Kind | "research" | "contest";
type Piece = { text: string; ref: LayoutRef };
type Row = LayoutSpan[];
type Flow = { section?: Section; entry?: LayoutAnchor; headingX?: number };
type FieldKey = IdentityField["key"];
const labels: Record<string, string> = {
  ...basicLabels, 姓名: "name", 手机号码: "phone", 手机号: "phone",
  联系电话: "phone", 电话号码: "phone", 邮箱: "email", 电子邮件: "email", 电子邮箱: "email",
  出生年月: "birthDate", 籍贯: "origin", 民族: "ethnicity", 现居地: "location", 联系地址: "location"
};
const additionalSections: Record<string, Section> = {
  科研经历: "research", 科研项目: "research", 科研实践: "research",
  科研竞赛: "contest", 竞赛经历: "contest", 学科竞赛: "contest", 科研与竞赛: "contest", 教育信息: "education", 主修课程: "education",
  获奖情况: "awards", 荣誉奖励: "awards", 实践经历: "campusExperience", 技能特长: "skills"
};
const compact = (text: string) => removeWhitespace(normalizeEvidence(text));
const translations: Record<Section, readonly string[]> = {
  basicInfo: ["BASICINFO", "BASICINFORMATION", "PERSONALINFO", "PERSONALINFORMATION", "CONTACTINFO", "CONTACTINFORMATION", "CONTACT"],
  education: ["EDUCATION", "EDUCATIONBACKGROUND", "EDUCATIONALBACKGROUND", "MAJORCOURSES", "COURSEWORK"],
  workExperience: ["WORKEXPERIENCE", "INTERNSHIPEXPERIENCE", "INTERNSHIPS", "PROFESSIONALEXPERIENCE"],
  projects: ["PROJECT", "PROJECTS", "PROJECTEXPERIENCE", "PROJECTEXPERIENCES"],
  research: ["RESEARCH", "RESEARCHEXPERIENCE", "RESEARCHPROJECTS"],
  contest: ["COMPETITIONS", "COMPETITIONEXPERIENCE"],
  awards: ["AWARDS", "HONORS", "HONORS&AWARDS", "HONORSANDCERTIFICATES", "HONORS&CERTIFICATES", "CERTIFICATES"],
  skills: ["SKILLS", "PROFESSIONALSKILLS", "TECHNICALSKILLS"],
  campusExperience: ["CAMPUS", "CAMPUSEXPERIENCE", "CAMPUSACTIVITIES"],
  selfEvaluation: ["SELFEVALUATION", "SELF-EVALUATION", "PROFILE"],
  jobIntent: ["CAREEROBJECTIVE", "JOBINTENTION"], other: ["OTHER", "OTHEREXPERIENCE"]
};
function section(text: string): Section | undefined {
  const title = compact(text).replace(/^[•●·\uF000-\uF8FF]/u, "").replace(/[:：]$/u, "");
  const bilingual = /^([\p{Script=Han}&]+)([A-Za-z][A-Za-z&/-]*)$/u.exec(title);
  const key = bilingual?.[1] ?? title;
  const old = Object.hasOwn(sectionNames, key) ? sectionNames[key] : undefined;
  const mapped = old === "basic" ? "basicInfo" : old === "work" ? "workExperience" : old === "campus" ? "campusExperience" : old;
  const kind = mapped ?? (Object.hasOwn(additionalSections, key) ? additionalSections[key] : undefined);
  if (kind && bilingual && !translations[kind].includes(bilingual[2].toUpperCase())) return undefined;
  return kind;
}
function piece(span: LayoutSpan): Piece {
  return { text: span.text, ref: { spanId: span.spanId, start: 0, end: Array.from(span.text).length } };
}
// Regex indices are UTF-16. Convert only at the boundary where the raw matched
// interval intersects each source run; every downstream reference uses scalars.
function slicePieces(pieces: Piece[], start: number, end: number): Piece[] {
  let offset = 0;
  const selected: Piece[] = [];
  for (const p of pieces) {
    const from = Math.max(0, start - offset), to = Math.min(p.text.length, end - offset);
    if (from < to) selected.push({
      text: p.text.slice(from, to), ref: {
        spanId: p.ref.spanId,
        start: p.ref.start + Array.from(p.text.slice(0, from)).length, end: p.ref.start + Array.from(p.text.slice(0, to)).length
      }
    });
    offset += p.text.length;
  }
  return selected;
}
const textOf = (pieces: { text: string }[]) => pieces.map(p => p.text).join("");
function median(values: number[]) {
  const sorted = values.sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 1;
}
function visualRows(spans: LayoutSpan[]): Row[] {
  const rows: Row[] = [];
  const mid = (s: LayoutSpan) => (s.bbox[1] + s.bbox[3]) / 2;
  for (const s of [...spans].sort((a, b) => mid(a) - mid(b) || a.bbox[0] - b.bbox[0] || a.spanId.localeCompare(b.spanId))) {
    const row = rows.at(-1), first = row?.[0];
    if (first && Math.abs(mid(s) - mid(first)) <= 0.46 * Math.max(first.bbox[3] - first.bbox[1], s.bbox[3] - s.bbox[1])) row!.push(s);
    else rows.push([s]);
  }
  return rows.map(row => row.sort((a, b) => a.bbox[0] - b.bbox[0] || a.spanId.localeCompare(b.spanId)));
}
// Only promote a gutter when the main column has independent section structure
// and several vertically overlapping rows in the other column. A pair of
// aligned fields in the personal/education table is insufficient evidence.
function gutter(rows: Row[], left: number, width: number, em: number, bodyOnLeft = false) {
  if (width <= 0) return undefined;
  // Inspect both orientations using coordinates that put the body on the right.
  const axis = 2 * left + width;
  const start = (span: LayoutSpan) => bodyOnLeft ? axis - span.bbox[2] : span.bbox[0];
  const end = (span: LayoutSpan) => bodyOnLeft ? axis - span.bbox[0] : span.bbox[2];
  const seeds: number[] = [];
  const edges = new Map<number, number>();
  for (const row of rows) for (const span of row) {
    const x = start(span), right = end(span), kind = section(span.text);
    edges.set(x, (edges.get(x) ?? 0) + 1);
    edges.set(right, (edges.get(right) ?? 0) - 1);
    if (x >= left + 0.2 * width && kind && (bodyOnLeft ? kind !== "basicInfo" : x <= left + 0.73 * width)) seeds.push(x);
  }
  if (!seeds.length) return undefined;
  // Sweep actual occupied intervals. Section titles give the general area
  // to inspect, while text on subsequent rows determines the gutter edges.
  const minimumSeed = Math.min(...seeds), maximumSeed = Math.max(...seeds);
  const gaps: { x: number; size: number; crossings: number }[] = [];
  const positions = [...edges.keys()].sort((a, b) => a - b);
  let crossings = 0;
  for (let i = 0; i + 1 < positions.length; i++) {
    crossings += edges.get(positions[i])!;
    const from = Math.max(positions[i], left + 0.15 * width, minimumSeed - (bodyOnLeft ? 0.65 : 0.3) * width);
    const to = Math.min(positions[i + 1], maximumSeed);
    if (to - from >= Math.max(em * 0.65, width * 0.012) && crossings <= rows.length * 0.25)
      gaps.push({ x: (from + to) / 2, size: to - from, crossings });
  }
  gaps.sort((a, b) => a.crossings - b.crossings || b.size - a.size);
  for (const { x } of gaps) {
    let leftRows = 0, rightRows = 0, leftTop = Infinity, leftBottom = -Infinity, rightTop = Infinity, rightBottom = -Infinity;
    const contactRows = new Set<string>();
    let inBody = !bodyOnLeft;
    for (const row of rows) {
      const lhs = row.filter(s => end(s) <= x), rhs = row.filter(s => start(s) >= x);
      if (bodyOnLeft) {
        const heading = section(textOf(rhs.filter(s => !decorationOnly(s.text))));
        if (heading) inBody = heading !== "basicInfo";
      }
      const hasRight = rhs.length > 0 && inBody;
      if (lhs.length) {
        leftRows++;
        leftTop = Math.min(leftTop, row[0].bbox[1]);
        leftBottom = row[0].bbox[3];
        // Aligned contacts beside the main body can identify a short sidebar.
        // Contacts in a table above the body heading cannot seed a split.
        const key = contactLabel(textOf(lhs)) ?? contactLabel(lhs[0].text);
        if (hasRight && key) contactRows.add(key);
      }
      if (hasRight) { rightRows++; rightTop = Math.min(rightTop, row[0].bbox[1]); rightBottom = row[0].bbox[3]; }
    }
    if (contactRows.size >= 2 && rightRows >= 3) return bodyOnLeft ? axis - x : x;
    if (!bodyOnLeft && leftRows >= 3 && rightRows >= 3 &&
        Math.min(leftBottom, rightBottom) - Math.max(leftTop, rightTop) > em * 3) return x;
  }
  return undefined;
}
function cells(row: Row, em: number) {
  const result: Row[] = [];
  for (const s of row) {
    const last = result.at(-1)?.at(-1);
    if (!last || s.bbox[0] - last.bbox[2] > em * 2.3) result.push([s]);
    else result.at(-1)!.push(s);
  }
  return result;
}
const labelSpace = String.raw`\p{White_Space}`;
const labelNames = Object.keys(labels).sort((a, b) => b.length - a.length).map(s => [...s].join(`${labelSpace}*`)).join("|");
const labelPrefix = new RegExp(`^${labelSpace}*(${labelNames})${labelSpace}*(?:[:：]|(?=${labelSpace}|$))`, "u");
const inlineLabel = new RegExp(`(?:${labelNames})${labelSpace}*[:：]`, "gu");
// Keep separators in the owning source range, outside the field value. Use
// these same intervals for corroboration and extraction so metadata before
// a contact cannot hide that contact from the preamble's name detection.
function inlineFields(text: string) {
  const prefix = labelPrefix.exec(text);
  if (!prefix) return [];
  const starts = [0, ...Array.from(text.matchAll(inlineLabel), m => m.index!)
    .filter(n => n > prefix[0].length - 1)];
  if (starts.length < 2) return [];
  return starts.map((start, i) => {
    const end = starts[i + 1] ?? text.length;
    const separator = i + 1 < starts.length ? /[\p{White_Space}|｜,，;；]+$/u.exec(text.slice(start, end)) : null;
    return { start, end, valueEnd: end - (separator?.[0].length ?? 0) };
  });
}
const nameShape = /^(?:[\p{Script=Han}]{2,5}|[A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+){1,3})$/u;
// Unlabeled display names need corroboration. This intentionally limited
// romanization vocabulary only affects inference; explicitly labeled names
// use the source text directly, including names outside this vocabulary.
const surnameSpellings = new Map(`
王 wang 李 li 张 zhang 刘 liu 陈 chen 杨 yang 黄 huang 赵 zhao 吴 wu 周 zhou 徐 xu 孙 sun 马 ma 朱 zhu 胡 hu 郭 guo
何 he 林 lin 高 gao 罗 luo 郑 zheng 梁 liang 谢 xie 宋 song 唐 tang 许 xu 韩 han 冯 feng 邓 deng 曹 cao 彭 peng
曾 zeng 肖 xiao 田 tian 董 dong 潘 pan 袁 yuan 蔡 cai 蒋 jiang 余 yu 于 yu 杜 du 叶 ye 程 cheng 魏 wei 苏 su
吕 lv 丁 ding 任 ren 沈 shen 姚 yao 卢 lu 姜 jiang 崔 cui 钟 zhong 谭 tan 陆 lu 汪 wang 范 fan 金 jin 石 shi
廖 liao 贾 jia 夏 xia 韦 wei 傅 fu 方 fang 白 bai 邹 zou 孟 meng 熊 xiong 秦 qin 邱 qiu 江 jiang 尹 yin
薛 xue 闫 yan 段 duan 雷 lei 侯 hou 龙 long 史 shi 陶 tao 黎 li 贺 he 顾 gu 毛 mao 郝 hao 龚 gong 邵 shao
万 wan 钱 qian 严 yan 覃 qin 武 wu 戴 dai 莫 mo 孔 kong 向 xiang 汤 tang 吉 ji 𠮷 ji 欧阳 ouyang
`.trim().match(/\S+ \S+/gu)!.map(pair => pair.split(" ") as [string, string]));
const pinyinSyllable = /^(?:zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])?(?:a|ai|an|ang|ao|e|ei|en|eng|er|i|ia|ian|iang|iao|ie|in|ing|iong|iu|o|ong|ou|u|ua|uai|uan|uang|ue|ui|un|uo|v|ve)$/u;
function recognizedSurname(han: string) {
  const chars = Array.from(han);
  const compound = chars.slice(0, 2).join("");
  return surnameSpellings.has(compound) ? compound : chars[0];
}
function romanizedName(han: string, latin: string): boolean {
  const words = latin.trim().toLowerCase().replace(/ü/gu, "v").split(/[\s'-]+/u);
  const chars = Array.from(han);
  const surname = recognizedSurname(han);
  const spelling = surnameSpellings.get(surname);
  if (!spelling || !words[0].startsWith(spelling) || words.length > 1 && words[0] !== spelling) return false;
  // Wanlin denotes two syllables while Qing denotes one. Enumerating up to
  // four short syllables bounds the work and respects the Han scalar count.
  const syllables = chars.length - Array.from(surname).length;
  const given = words.join("").slice(spelling.length);
  if (!syllables || given.length > 6 * syllables) return false;
  function matches(rest: string, count: number): boolean {
    if (count === 1) return pinyinSyllable.test(rest);
    for (let end = 1; end <= Math.min(6, rest.length - 1); end++)
      if (pinyinSyllable.test(rest.slice(0, end)) && matches(rest.slice(end), count - 1)) return true;
    return false;
  }
  return matches(given, syllables);
}
const phoneShape = /^(?:\(\+\d{1,3}\)|\+)?[\d() -]+$/;
const barePhone = /^(?:\+?86)?1[3-9]\d{9}$/;
const emailShape = /^[\p{L}\p{M}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u;
const addressToken = /^[^@\p{White_Space}:：<>，；;]+@[^@\p{White_Space}:：<>，；;]+\.[^@.\p{White_Space}:：<>，；;]+$/u;
const phoneToken = String.raw`(?:(?:\+?86|\(\+?86\))[ -]*)?1[3-9]\d[ -]*\d{4}[ -]*\d{4}`;
const emailToken = String.raw`[A-Za-z0-9_.%+'-]+\s*@\s*[A-Za-z0-9-]+(?:\s*\.\s*[A-Za-z0-9-]+)+`;
const twoContacts = new RegExp(`^\\s*(?:(${phoneToken})([\\s|｜,，]+)(${emailToken})|(${emailToken})([\\s|｜,，]+)(${phoneToken}))\\s*$`, "u");
const projectRole = /[（(][^（）(),，。；]{0,40}(?:负责人|队长|组长|成员|主程|开发者|设计师|工程师|贡献者|实习生)[）)]$/u;
const dateTitle = (text: string) => !dateOnly.test(text) && (dateAtStart.test(text) || dateAtEnd.test(text) || compactProjectDate.test(text));
const startsBullet = (text: string) => bulletStart.test(text) || /^[-▪◦]/u.test(text);
const unresolvedHeading = (text: string) => /^[\p{Script=Han}]{2,12}(?:经历|奖项|技能|评价)$/u.test(compact(text).replace(/[:：]$/u, ""));
const datedSections = new Set<Section>(["projects", "research", "contest", "workExperience", "campusExperience", "education"]);
const outcome = /(?:[一二三特等]+奖|优胜奖|金奖|银奖|铜奖|冠军|亚军|获奖|奖学金)/u;
function contactLabel(text: string) {
  const match = labelPrefix.exec(text);
  if (!match) return undefined;
  const key = labels[compact(match[1])];
  return key === "email" || key === "phone" || key === "name" ? key : undefined;
}
function hasIdentityEvidence(text: string): boolean {
  const fields = inlineFields(text);
  if (fields.length) return fields.some(({ start, valueEnd }) => hasIdentityEvidence(text.slice(start, valueEnd)));
  const prefix = labelPrefix.exec(text), value = text.slice(prefix?.[0].length ?? 0)
    .replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
  if (!value) return false;
  const key = prefix && labels[compact(prefix[1])];
  const normalized = compact(value);
  if (key === "name") return nameShape.test(normalizeEvidence(value));
  if (key === "phone") return phoneShape.test(normalized) && /^\+?[0-9]{3,20}$/.test(normalized.replace(/[()-]/g, ""));
  if (key === "email") return emailShape.test(normalized) && comparableEmail(normalized);
  return !key && (emailShape.test(value) && comparableEmail(value) || barePhone.test(normalized.replace(/[()-]/g, "")) || twoContacts.test(value));
}
function cleanKey(key: FieldKey, value: string) {
  const normalized = compact(value);
  if (key === "phone") return normalized.replace(/[()\-]/g, "");
  return key === "email" ? lowercaseEmail(normalized) : normalized;
}

function startsEntry(kind: Kind, text: string, bullet: boolean, projectTitle: boolean): boolean {
  switch (kind) {
    case "projects": return projectTitle || dateOnly.test(text);
    case "campusExperience": return projectTitle || bullet && campusRoleLine.test(text);
    case "workExperience": return projectTitle;
    case "education": return dateAtStart.test(text) || /(?:大学|学院|学校)/u.test(text) &&
      (/(?:本科|硕士|博士)/u.test(text) || dateAtEnd.test(text));
    case "skills": return bullet || skillHeading.test(text);
    case "awards": return bullet || /^\d{4}/u.test(text) || outcome.test(text);
    case "basicInfo": return true;
    default: return false;
  }
}

export function planFromLayout(raw: unknown): ResumeParsePlanV2 {
  const layout = validateResumeLayout(raw);
  const plan: ResumeParsePlanV2 = {
    version: "resume-parse-plan-v2", fileId: layout.fileId, sourceRevision: layout.sourceRevision,
    anchors: [], identityFields: [], nonContentRefs: []
  };
  const candidates: { field: IdentityField; owner: LayoutAnchor; explicit: boolean }[] = [];
  const unresolved = new Set<FieldKey>();
  const overlays = new Map<string, LayoutSpan[]>();
  const retained: LayoutSpan[] = [];
  for (const s of [...layout.spans].sort((a, b) => a.spanId.localeCompare(b.spanId))) {
    const key = JSON.stringify([s.page, s.bbox, s.text]);
    const group = overlays.get(key);
    if (group) group.push(s);
    else { retained.push(s); overlays.set(key, [s]); }
  }
  function anchor(kind: Kind, pieces: Piece[], review = false) {
    const entry = { anchorId: "a" + (plan.anchors.length + 1), kind, sourceRefs: pieces.map(p => p.ref), needsReview: review };
    plan.anchors.push(entry);
    return entry;
  }
  function identity(pieces: Piece[], prominent = false, ownerOverride?: LayoutAnchor) {
    const text = textOf(pieces), match = labelPrefix.exec(text);
    const separate = pieces.length > 1 ? labelPrefix.exec(pieces[0].text) : null;
    const prefix = match ?? (separate?.[0] === pieces[0].text ? separate : null);
    const label = prefix?.[1];
    const offset = prefix?.[0].length ?? 0;
    const body = text.slice(offset);
    let first = 0, end = body.length;
    while (first < end && !removeWhitespace(body[first])) first++;
    while (end > first && !removeWhitespace(body[end - 1])) end--;
    const value = body.slice(first, end), normalized = compact(value);
    const digits = normalized.replace(/[()-]/g, "");
    const labeled = label && labels[compact(label)];
    const email = removeWhitespace(value);
    const emailSpelling = normalizeEvidence(value).replace(/\s*([.@])\s*/gu, "$1");
    const key = labeled || (addressToken.test(emailSpelling) ? "email" : barePhone.test(digits) ? "phone" :
      prominent && nameShape.test(normalizeEvidence(value)) ? "name" : undefined);
    if (!key) return false;
    const owner = ownerOverride ?? anchor("basicInfo", pieces);
    if (key !== "name" && key !== "phone" && key !== "email") return true;
    const valid = key === "name" ? nameShape.test(normalizeEvidence(value)) : key === "phone" ?
      phoneShape.test(normalized) && /^\+?\d{3,20}$/.test(digits) : emailShape.test(emailSpelling) && comparableEmail(normalized);
    if (!value || !valid || Array.from(value).length > 2000 ||
        (key === "email" && Array.from(normalized).length > 2000) || pieces.length > 500) {
      owner.needsReview = true;
      if (value) unresolved.add(key);
      return true;
    }
    const start = offset + first;
    const refs = slicePieces(pieces, start, start + value.length).map(p => p.ref);
    candidates.push({ owner, explicit: Boolean(label), field: { key, label: label ?? ({ name: "姓名", email: "邮箱", phone: "电话" })[key], value: key === "email" ? email : value, sourceRefs: refs, confidence: label ? 0.98 : 0.85 } });
    return true;
  }
  function content(flow: Flow, row: Row, em: number, forceOther = false, nearContact = false) {
    const text = textOf(row).trim(), normalized = normalizeEvidence(text);
    const substantive = row.filter(s => !decorationOnly(s.text));
    const heading = section(text) ?? section(textOf(substantive));
    if (heading) {
      flow.section = heading; flow.entry = undefined; flow.headingX = row[0].bbox[0];
      plan.nonContentRefs.push(...row.map(s => ({ ...piece(s).ref, reason: decorationOnly(s.text) ? "decoration" as const : "heading" as const })));
      return;
    }
    const pieces = row.map(piece);
    const personalRegion = !flow.section || flow.section === "basicInfo";
    if (!personalRegion && flow.headingX !== undefined) {
      // A single detached cell cannot establish a second column or an author's
      // identity. Preserve its label/value privately if the main row starts
      // independently at its section margin.
      const margin = flow.headingX;
      const split = row.findIndex(span => span.bbox[0] >= margin - 3 * em);
      if (split > 0) {
        const detached = row.slice(0, split);
        if (detached.every(s => s.bbox[2] <= row[split].bbox[0] - 2 * em) &&
          (contactLabel(textOf(detached)) || contactLabel(detached[0].text))) {
          anchor("basicInfo", detached.map(piece), true);
          content(flow, row.slice(split), em, forceOther);
          return;
        }
      }
    }
    if (personalRegion && row.length > 1 && row[0].fontSize >= em * 1.45 &&
        /^[\p{Script=Han}]{2,5}$/u.test(row[0].text) && !labelPrefix.test(row[0].text)) {
      // Read the bilingual pair before processing individual table cells.
      // Otherwise a rejected translation can still turn into an inferred
      // name when a wider horizontal gap separates the two scripts.
      let end = 1;
      while (end < row.length && /^[A-Za-zÜü' -]+$/u.test(row[end].text)) end++;
      if (end > 1) {
        const latin = row.slice(1, end);
        if (nearContact && romanizedName(row[0].text, latin.map(s => s.text).join(" "))) {
          identity([piece(row[0])], true);
          anchor("basicInfo", latin.map(piece));
        } else {
          const privateCandidate = flow.section === "basicInfo" || surnameSpellings.has(recognizedSurname(row[0].text));
          anchor(privateCandidate ? "basicInfo" : "other", row.slice(0, end).map(piece), true);
        }
        if (end < row.length) content(flow, row.slice(end), em, forceOther, nearContact);
        return;
      }
    }
    const groups = cells(row, em);
    // A left-aligned label and its next value may be separate table cells.
    // Combine before projection; multiple labeled fields on a line still
    // produce independent owners, even if a PDF writer used a single run.
    const remainder: Row = [];
    for (let i = 0; i < groups.length; i++) {
      let group = groups[i], rawText = textOf(group);
      if (!personalRegion) {
        remainder.push(...group);
        continue;
      }
      const prefix = labelPrefix.exec(rawText);
      if (prefix?.[0] === rawText && groups[i + 1] && !labelPrefix.test(textOf(groups[i + 1]))) {
        group = [...group, ...groups[++i]]; rawText = textOf(group);
      }
      const groupPieces = group.map(piece);
      const fields = inlineFields(rawText);
      if (fields.length) {
        for (const { start, end, valueEnd } of fields) {
          const owner = anchor("basicInfo", slicePieces(groupPieces, start, end));
          identity(slicePieces(groupPieces, start, valueEnd), false, owner);
        }
        continue;
      }
      const prominent = nearContact && !forceOther && group[0].fontSize >= em * 1.45 &&
        surnameSpellings.has(recognizedSurname(compact(rawText))) &&
        !/(?:经历|素质|探索|技能|简历|教育|信息|评价|介绍|项目|特长|背景|情况|能力)$/u.test(compact(rawText));
      const pair = twoContacts.exec(rawText);
      if (pair && comparableEmail(removeWhitespace(rawText))) {
        const owner = anchor("basicInfo", groupPieces);
        const first = pair[1] ?? pair[4], delimiter = pair[2] ?? pair[5], second = pair[3] ?? pair[6];
        const start = rawText.length - rawText.trimStart().length;
        const next = start + first.length + delimiter.length;
        identity(slicePieces(groupPieces, start, start + first.length), false, owner);
        identity(slicePieces(groupPieces, next, next + second.length), false, owner);
      } else if (!identity(groupPieces, prominent)) remainder.push(...group);
    }
    if (!remainder.length) return;
    if (remainder.length !== row.length) { content(flow, remainder, em, forceOther, nearContact); return; }
    const fieldName = /^(?:项目描述|项目介绍|项目内容|项目职责|主要职责|个人职责|项目成果|工作职责|主要工作|技术栈|职责|工作内容|主修|成绩|核心课程|专业|院校|GPA)(?:\s*[:：]|$)/iu;
    const styled = row.every(s => s.bold || s.fontSize >= em * 1.35);
    const roleTitle = (flow.section === "projects" || flow.section === "research") && projectRole.test(normalized);
    const unknown = forceOther || normalized === "综合素质" || (!roleTitle && !fieldName.test(normalized) &&
      (unresolvedHeading(normalized) || styled && normalized.length <= 35 &&
      !(flow.section === "education" && normalized.startsWith("主修课程")) && !dateTitle(normalized) && !/[。；，：:]/u.test(normalized)));
    if (unknown) { flow.section = "other"; flow.entry = anchor("other", pieces, true); return; }
    if (row.every(s => decorationOnly(s.text))) {
      plan.nonContentRefs.push(...pieces.map(p => ({ ...p.ref, reason: "decoration" as const }))); return;
    }
    const active = flow.section;
    if (active === "awards" && groups.length > 1) {
      const entries: Row[] = [];
      let hasTitle = false;
      for (const g of groups) {
        const t = textOf(g).trim();
        const startsAward = startsBullet(t) || /^\d{4}/u.test(t) || outcome.test(t);
        if (!entries.length || hasTitle && startsAward) {
          entries.push([]); hasTitle = false;
        }
        entries.at(-1)!.push(...g);
        if (/\p{L}/u.test(t.replace(/[年月日]/gu, ""))) hasTitle = true;
      }
      if (entries.length > 1) {
        for (const entry of entries) flow.entry = anchor("awards", entry.map(piece));
        return;
      }
    }
    const isBullet = startsBullet(normalized);
    const projectTitle = !isBullet && (dateTitle(normalized) || projectRole.test(normalized));
    let kind: Kind;
    if (active === "contest" || active === "research") {
      if (flow.entry?.kind === "projects" && /^(?:[•●·]\s*)?(?:成果|成效|结果|产出)[:：]/u.test(normalized)) kind = "projects";
      else if (!isBullet && outcome.test(normalized) && !/(?:负责|开发|设计|搭建)/u.test(normalized)) kind = "awards";
      else if (projectTitle || /(?:科研项目|研究项目|课题|实验|项目描述|负责|开发)/u.test(normalized)) kind = "projects";
      else kind = flow.entry?.kind ?? "other";
    } else kind = active ?? "other";
    const start = startsEntry(kind, normalized, isBullet, projectTitle) || !active;
    if (!flow.entry || flow.entry.kind !== kind || start) flow.entry = anchor(kind, pieces, kind === "other" || kind === "basicInfo");
    else flow.entry.sourceRefs.push(...pieces.map(p => p.ref));
  }

  function processRows(flow: Flow, rows: Row[], em: number) {
    // Scope identity evidence to the preamble or personal section within
    // this column. Photo gaps and intervening metadata change row distances.
    const corroborated = new Set<Row>();
    let personal = !flow.section || flow.section === "basicInfo", start = 0;
    const evidence = new Set<Row>();
    function closeRegion(end: number) {
      if (evidence.size) {
        for (let j = start; j < end; j++) {
          const local = rows[j];
          if (!evidence.has(local) || evidence.size > 1 || cells(local, em).slice(1).some(group => hasIdentityEvidence(textOf(group))))
            corroborated.add(local);
        }
      }
      evidence.clear();
    }
    for (let j = 0; j < rows.length; j++) {
      const local = rows[j], kind = section(textOf(local.filter(span => !decorationOnly(span.text))));
      if (kind && (kind === "basicInfo") !== personal) {
        closeRegion(j);
        personal = kind === "basicInfo";
        start = j;
      }
      if (personal && cells(local, em).some(group => hasIdentityEvidence(textOf(group)))) evidence.add(local);
    }
    closeRegion(rows.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], next = rows[i + 1];
      if (next && flow.section && datedSections.has(flow.section) && next[0].bbox[1] - row[0].bbox[3] <= 2.5 * em) {
        const currentText = normalizeEvidence(textOf(row).trim()), nextText = normalizeEvidence(textOf(next).trim());
        const isTitle = (t: string) => !section(t) && !unresolvedHeading(t) && !startsBullet(t) && !dateAtStart.test(t) && !dateAtEnd.test(t) &&
          t.length <= 100 && !/[。；，：:]$/u.test(t);
        // A role title following a date supplies stronger boundary evidence
        // than an unmarked preceding continuation. Both orders retain raw refs.
        const following = rows[i + 2];
        const forwardTitle = following && following[0].bbox[1] - next[0].bbox[3] <= 2.5 * em &&
          projectRole.test(normalizeEvidence(textOf(following)));
        const dateAfterTitle = dateOnly.test(nextText) && isTitle(currentText) && (!forwardTitle || projectRole.test(currentText));
        const dateBeforeTitle = dateOnly.test(currentText) && isTitle(nextText);
        if (dateAfterTitle || dateBeforeTitle) {
          content(flow, [...row, ...next], em);
          i++;
          continue;
        }
      }
      const label = labelPrefix.exec(textOf(row));
      if ((!flow.section || flow.section === "basicInfo") && label && label[0] === textOf(row) && next && !section(textOf(next)) && !labelPrefix.test(textOf(next)) &&
        Math.abs(row[0].bbox[0] - next[0].bbox[0]) <= 1.5 * em && next[0].bbox[1] - row[0].bbox[3] <= 2.5 * em &&
        cells(next, em).length === 1) {
        identity([...row, ...next].map(piece)); i++;
        continue;
      }
      content(flow, row, em, false, corroborated.has(row));
    }
  }

  const main: Flow = {};
  const priorHeaders = new Set<string>();
  for (const page of [...layout.pages].sort((a, b) => a.page - b.page)) {
    const spans = retained.filter(s => s.page === page.page);
    if (!spans.length) continue;
    const ordered = visualRows(spans);
    const em = median(spans.map(s => s.fontSize || s.bbox[3] - s.bbox[1]).filter(n => n > 0));
    const headerBottom = ordered[0][0].bbox[1] + 6 * em;
    const firstAnchor = plan.anchors.length;
    const firstCandidate = candidates.length;
    const rows = ordered.filter((row, index) => {
      const t = compact(textOf(row));
      const title = index === 0 && /^(?:个人简历|求职简历|RESUME|CURRICULUMVITAE)$/iu.test(t);
      const folio = index === ordered.length - 1 && (t === `第${page.page}页/共${layout.pageCount}页` || t === `第${page.page}页`);
      if (title || folio) plan.nonContentRefs.push(...row.map(s => ({ ...piece(s).ref, reason: "heading" as const })));
      return !title && !folio;
    });
    let index = 0;
    // A previously private contact repeated at the top of a continuation
    // page keeps its own evidence without changing the active body entry.
    while (index < rows.length && rows[index][0].bbox[1] <= headerBottom && priorHeaders.has(compact(textOf(rows[index])))) {
      anchor("basicInfo", rows[index++].map(piece));
    }
    const left = Math.min(...spans.map(s => s.bbox[0])), width = Math.max(...spans.map(s => s.bbox[2])) - left;
    const dividers = layout.rules.filter(r => r.page === page.page && r.bbox[2] - r.bbox[0] >= width * 0.78 &&
      r.bbox[3] - r.bbox[1] <= em).map(r => r.bbox[1]).sort((a, b) => a - b);
    for (const bottom of [...dividers, Infinity]) {
      const band: Row[] = [];
      while (index < rows.length && rows[index][0].bbox[1] < bottom) band.push(rows[index++]);
      if (!band.length) continue;
      const leftMainSplit = gutter(band, left, width, em, true);
      const split = leftMainSplit ?? gutter(band, left, width, em);
      if (split === undefined) { processRows(main, band, em); continue; }
      let side: Row[] = [], body: Row[] = [];
      const flush = () => {
        const aside: Flow = {};
        processRows(aside, side, em);
        processRows(main, body, em);
        side = []; body = [];
      };
      for (const row of band) {
        if (row.some(s => s.bbox[0] < split && s.bbox[2] > split)) {
          flush(); content(main, row, em, !section(textOf(row))); continue;
        }
        const lhs = row.filter(s => s.bbox[2] <= split), rhs = row.filter(s => s.bbox[2] > split);
        const [bodyRow, sideRow] = leftMainSplit === undefined ? [rhs, lhs] : [lhs, rhs];
        if (sideRow.length) side.push(sideRow);
        if (bodyRow.length) body.push(bodyRow);
      }
      flush();
    }
    const privateSpans = new Set(plan.anchors.slice(firstAnchor).filter(a => a.kind === "basicInfo")
      .flatMap(a => a.sourceRefs.map(r => r.spanId)));
    const contactSpans = new Set(candidates.slice(firstCandidate)
      .flatMap(c => c.owner.sourceRefs.map(r => r.spanId)));
    for (const row of rows) {
      if (row[0].bbox[1] > headerBottom) break;
      if (row.some(s => contactSpans.has(s.spanId)) && row.every(s => privateSpans.has(s.spanId)))
        priorHeaders.add(compact(textOf(row)));
    }
  }
  for (const key of ["name", "email", "phone"] as const) {
    const found = candidates.filter(c => c.field.key === key);
    if (!found.length) continue;
    const explicitNames = key === "name" ? found.filter(c => c.explicit) : [];
    const preferred = explicitNames.length ? explicitNames : found;
    const values = new Set(preferred.map(c => cleanKey(key, c.field.value)));
    if (unresolved.has(key) || values.size !== 1) {
      for (const c of found) c.owner.needsReview = true;
    } else {
      plan.identityFields.push(preferred[0].field);
      for (const c of found) if (!values.has(cleanKey(key, c.field.value))) c.owner.needsReview = true;
    }
  }
  // Contract permits duplicate only when a complete corresponding content run
  // survived. A repeated heading/decoration has its original noncontent reason.
  const reasons = new Map(plan.nonContentRefs.map(r => [r.spanId, r.reason]));
  const whole = new Set(plan.anchors.flatMap(a => a.sourceRefs).filter(r => r.start === 0).map(r => r.spanId + ":" + r.end));
  for (const [original, ...copies] of overlays.values()) for (const s of copies) {
    const ref = piece(s).ref, reason = reasons.get(original.spanId);
    if (reason || whole.has(original.spanId + ":" + ref.end)) plan.nonContentRefs.push({ ...ref, reason: reason ?? "duplicate" });
    else anchor("basicInfo", [piece(s)], true);
  }
  return validateResumeParsePlanV2(plan, layout);
}
