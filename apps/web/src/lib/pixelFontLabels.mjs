// 像素字体标签层共享模块：组件（TS）与导出/接口（服务端 .mjs）共用一份字符集与文案。
// 字形子集交给 /api/pixel-font 按需生成，导出时内嵌 data URI，见 server/pixel-font.mjs。

export const PIXEL_FONT_FAMILY = "FusionPixel";

// 固定 UI 文案层：章节导航、按钮、档案计数、详情栏、展开项、兜底标题、P1 装饰文案，
// 以及动效版的英文副标题（Personal Portfolio / About me / Project archive / Experience & skills / Get in touch）
// 与跑马灯欢迎语（Welcome to my portfolio website!）——字母由 ASCII 行覆盖，这里只补标点。
// 新增固定文案时同步补进这里，页面测试会校验章节与按钮字形覆盖。
const PIXEL_FONT_FIXED_TEXT = [
  "起点关于作品经历联系",
  "查看作品查看经历了解更多联系我回到起点进入项目",
  "章节个项目项目详情关闭项目详情",
  "展开内容查看条目原文查看项目原文",
  "未命名项目作品档案经历与能力关于我取得联系",
  "你好！向下滚动存档",
  "直接阅读经历",
  "0123456789",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  " ↘↗↑×★·-—▼▶!&%.",
  // 已确认成果的单位与小数点（campus-metric / award 单位集合，含 AWARD_UNITS 的 项/个/次）
  "万人百点分期场篇次",
].join("");

export const PIXEL_FONT_LABEL_TEXT = Array.from(new Set(PIXEL_FONT_FIXED_TEXT)).join("");

// 请求字符数上限：标签层约 130 个去重字形，加上常见姓名仍有富余；服务端按同一上限校验。
const GLYPH_LIMIT = 192;

export function pixelFontGlyphs(name = "") {
  const merged = new Set(Array.from(PIXEL_FONT_LABEL_TEXT));
  for (const char of Array.from(name.trim()).slice(0, GLYPH_LIMIT)) merged.add(char);
  return Array.from(merged).slice(0, GLYPH_LIMIT).join("");
}

export function pixelFontFaceCss(src) {
  return `@font-face{font-family:"${PIXEL_FONT_FAMILY}";src:url(${src}) format("woff2");font-display:swap;}`;
}

export function pixelFontRequestHref(name) {
  return `/api/pixel-font?text=${encodeURIComponent(pixelFontGlyphs(name))}`;
}

export function pixelFontChapterLabels() {
  return { top: "起点", about: "关于", works: "作品", experience: "经历", contact: "联系" };
}

/** Public display headings only. Never collect resume body, evidence or PDF text. */
export function pixelFontHeadingText(config) {
  const parts = [PIXEL_FONT_LABEL_TEXT, '荣誉记录窗口视图全部记录国际级国家级省部级省级市级校级其他技能工具箱展开全部技能收起全部技能想法，在实践中生长基本信息求职意向自我评价教育背景实习/工作经历项目经历荣誉奖项校园经历专业技能其他作品集', config?.content?.profile?.name ?? ''];
  for (const section of config?.content?.resume?.sections ?? []) {
    for (const item of section.items ?? []) {
      parts.push(item.title ?? '');
      if (section.kind === 'basicInfo') for (const fact of item.facts ?? []) {
        if (fact.key === 'name') parts.push(fact.value ?? '');
      }
    }
  }
  return Array.from(new Set(Array.from(parts.join('')))).join('');
}

/** Disjoint unicode ranges allow arbitrarily many title glyphs with bounded GET requests. */
export function pixelFontHeadingCss(text) {
  const glyphs = Array.from(new Set(Array.from(text)));
  const faces = [];
  for (let start = 0; start < glyphs.length; start += GLYPH_LIMIT) {
    const chunk = glyphs.slice(start, start + GLYPH_LIMIT);
    const src = `/api/pixel-font?text=${encodeURIComponent(chunk.join(''))}`;
    const range = chunk.map(char => `U+${char.codePointAt(0).toString(16)}`).join(',');
    faces.push(`@font-face{font-family:"${PIXEL_FONT_FAMILY}";src:url("${src}") format("woff2");font-display:swap;unicode-range:${range};}`);
  }
  return faces.join('');
}
