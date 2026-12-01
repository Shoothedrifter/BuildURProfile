import { afterEach, expect, it } from "vitest";
import cssSource from "./styles.css?raw";
import workflowSource from "./components/workflow-ui.css?raw";
import "./styles.css";

afterEach(() => {
  document.body.replaceChildren();
});

// CSS Grid 规范：grid-template 里的命名区域必须构成单个矩形；
// 一旦某名字的格子被切断（例如 press 行插进 stage 跨度中间），整条声明无效，
// 浏览器直接丢弃——布局退化为自动放置，元素互相重叠。jsdom 不做真实布局，
// 因此这里对 styles.css 源文本做静态校验，防止再次引入非矩形区域。

function gridTemplateDeclarations(css: string): string[] {
  return Array.from(css.matchAll(/(?:^|[^-\w])grid-template\s*:\s*([^;]+);/g), match => match[1]);
}

function nonRectangularAreas(declaration: string): string[] {
  const rows = Array.from(declaration.matchAll(/"([^"]+)"/g), match => match[1].trim().split(/\s+/));
  const cells = new Map<string, Array<[number, number]>>();
  rows.forEach((row, r) => row.forEach((name, c) => {
    if (name === ".") return;
    const list = cells.get(name) ?? [];
    list.push([r, c]);
    cells.set(name, list);
  }));
  const broken: string[] = [];
  for (const [name, list] of cells) {
    const rowsUsed = list.map(([r]) => r), colsUsed = list.map(([, c]) => c);
    const box = (Math.max(...rowsUsed) - Math.min(...rowsUsed) + 1) * (Math.max(...colsUsed) - Math.min(...colsUsed) + 1);
    if (box !== list.length) broken.push(name);
  }
  return broken;
}

it("keeps every named grid-template area rectangular", () => {
  const broken = gridTemplateDeclarations(cssSource).flatMap(nonRectangularAreas);
  expect(broken).toEqual([]);
});

// 像素画必须整数倍缩放：头像源是 512x512（16x 的 32 网格），舞台主宽度
// 收敛到 32rem（=512px，1:1）才能让 image-rendering: pixelated 的颗粒均匀；
// 非整数倍（如 24rem=384px=0.75x）会出现像素列宽不一的糊感。
it("keeps the hero stage at an integer multiple of the 512px portrait source", () => {
  const stage = cssSource.match(/\.pixel-stage\s*\{[^}]*\}/)?.[0] ?? "";
  expect(stage).toMatch(/width:\s*min\(100%,\s*32rem\)/);
});

it("bounds the desktop hero stage track independently of the SVG's intrinsic size", () => {
  const hero = cssSource.match(/\.pixel-hero\s*\{[^}]*\}/)?.[0] ?? "";
  expect(hero).toMatch(/\/\s*minmax\(0,\s*1fr\)\s+min\(48%,\s*32rem\)/);
});

// 像素画布纪律（对标 jld2nd.dev）：纯实心黑画布 + 真实方块装饰。
// 任何 gradient（CRT 扫描线、repeating 线网格、mask 渐隐）都会把「方块像素」
// 退化成「纹理」，这是横线状背景的根因，禁止再次引入。
it("keeps the pixel canvas free of gradients", () => {
  const blocks = cssSource.match(/\.pixel-[\w-]+[^{}]*\{[^}]*\}/g) ?? [];
  const offenders = blocks.filter(block => block.includes("gradient("));
  expect(offenders).toEqual([]);
});

// 画布必须是中性黑（jld2nd 同款 #121212）；蓝黑底色会让暗部发蓝灰，
// 削弱「纯黑画布」的观感。面板与边框令牌同样走中性灰黑。
it("uses a neutral black canvas", () => {
  expect(cssSource).toMatch(/--pixel-page:\s*#121212/);
  expect(cssSource).toMatch(/--pixel-panel:\s*#1a1a1c/);
  expect(cssSource).toMatch(/--pixel-border:\s*#3d3d44/);
});

// UI accent 全套对齐 jld2nd 原站令牌：lime #CEFF00 强调、纯白正文、#9e9e9e 灰、
// 纯黑硬边投影。头像管线使用同一套固定色板，同框不冲突。
it("aligns UI tokens with the jld2nd palette", () => {
  expect(cssSource).toMatch(/--pixel-accent:\s*#ceff00/);
  expect(cssSource).toMatch(/--pixel-text:\s*#ffffff/);
  expect(cssSource).toMatch(/--pixel-muted:\s*#9e9e9e/);
  expect(cssSource).toMatch(/--pixel-shadow:\s*#000000/);
});

// 预设按钮底色接替：五个预设各有个性化底色；macaron 接替 warm 后，
// 旧 data-preset="warm" 规则是死规则（按钮不再渲染该值），不得残留。
it("styles the macaron preset button and drops the retired warm rule", () => {
  expect(cssSource).toMatch(/\.proof-style-options button\[data-preset="macaron"\]\s*\{[^}]*background/);
  expect(cssSource).not.toMatch(/data-preset="warm"/);
});

// style.html 诊断：通用样张固定浅绿底，切到理性简约时预览不「换肤」。
// 默认舞台改米白（pv-min），各模板再各自覆盖；jsdom 不做布局，只能钉源文本。
it("keeps the generic preview stage warm off-white instead of green", () => {
  const snapshot = cssSource.match(/\n\.proof-portfolio-snapshot\s*\{[^}]*\}/)?.[0] ?? "";
  expect(snapshot).toMatch(/background:\s*#f6f4f0/);
  expect(snapshot).not.toMatch(/#e6f2e7/);
});

// style.html：模板卡三列一排（窄屏两列），五张卡占两行
it("lays the template cards out in three columns", () => {
  const options = workflowSource.match(/\.workflow-ui \.proof-style-options\s*\{[^}]*\}/)?.[0] ?? "";
  expect(options).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
});

// upload.html .dropzone：300px 高的虚线框；.is-hover 边框转实线 orange；进度条纹爬动，reduced-motion 下停住
it("matches the upload mockup drop zone, hover and crawling progress bar", () => {
  const zone = cssSource.match(/\n\.home-upload \.proof-upload-card\s*\{[^}]*\}/)?.[0] ?? "";
  expect(zone).toMatch(/min-height:\s*300px/);
  expect(zone).toMatch(/border-width:\s*1\.5px;\s*border-style:\s*dashed/);
  // 颜色由基础规则给（--proof-line）；同特异性后置的 border 简写会压掉悬停实线与校验失败红边，不得再写
  expect(zone).not.toMatch(/border-color|[^-]border:\s/);
  const hover = cssSource.match(/\n\.home-upload \.proof-upload-card\[data-dragging\]\s*\{[^}]*\}/)?.[0] ?? "";
  expect(hover).toMatch(/border-style:\s*solid/);
  expect(hover).toMatch(/border-color:\s*var\(--workflow-orange\)/);
  // upload.html .is-error 只换色不换线型：红虚线来自基础 [data-error] 规则的 danger 色
  expect(cssSource).toMatch(/\n\.proof-upload-card\[data-error\]\s*\{[^}]*border-color:\s*var\(--workflow-danger\)/);
  expect(cssSource).toMatch(/@keyframes proof-crawl/);
  expect(cssSource).toMatch(/\.proof-parse-card \.proof-progress-fill\s*\{[^}]*animation:\s*proof-crawl/);
  expect(workflowSource).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*\.proof-progress-fill\s*\{\s*animation:\s*none/);
});

// 校验失败的红框上拖入新文件是允许的（投放会替换失败文件），悬停反馈要压过 [data-error] 的红底与 default 光标
it("lets a drag hover override the validation-failure tint on the upload drop zone", () => {
  const hover = cssSource.match(/\n\.home-upload \.proof-upload-card\[data-error\]\[data-dragging\]\s*\{[^}]*\}/)?.[0] ?? "";
  expect(hover).toMatch(/background:\s*var\(--proof-accent-soft\)/);
  expect(hover).toMatch(/cursor:\s*pointer/);
});

// 展开后的细节 ul 在 <details> 里，不是 .proof-privacy 的 flex 子项：flex-basis 对它无效，别再写回去
it("does not declare flex-basis on the disclosure details list", () => {
  const list = cssSource.match(/\n\.proof-privacy ul\s*\{[^}]*\}/)?.[0] ?? "";
  expect(list).not.toMatch(/flex-basis/);
});

// 条目徽标三态里 wait / ok 只换 border-color、auto 写 1px 实线：基类不预留透明边框，切到「已识别」时徽标会长出 2px
it("reserves the entry badge border so switching states does not change its size", () => {
  const base = workflowSource.match(/\n\.workflow-ui \.proof-entry-badge\s*\{[^}]*\}/)?.[0] ?? "";
  expect(base).toMatch(/border:\s*1px solid transparent/);
});

// upload.html .m-card：右栏卡 20px 内边距；标题到栅格的间距与风格页一致
it("tightens the upload rules card padding and the heading gap", () => {
  const rules = cssSource.match(/\n\.home-upload \.proof-upload-rules\s*\{[^}]*\}/)?.[0] ?? "";
  expect(rules).toMatch(/padding:\s*20px/);
  const layout = cssSource.match(/\n\.home-upload \.proof-upload-layout\s*\{[^}]*\}/)?.[0] ?? "";
  expect(layout).toMatch(/margin-top:\s*12px/);
});

it("keeps the legacy entry selector spaced and limits right alignment to Agent tools", () => {
  document.body.innerHTML = `
    <div class="proof-entry-top" data-testid="legacy-entry">
      <label><input type="checkbox" />用于展示</label>
      <span>PDF · 第 1 页</span>
    </div>
    <div class="proof-entry-top proof-entry-top--tools" data-testid="agent-tools">
      <div class="proof-entry-tools">条目工具</div>
    </div>`;

  const legacy = document.querySelector<HTMLElement>("[data-testid='legacy-entry']")!;
  const legacyLabel = legacy.querySelector<HTMLLabelElement>("label")!;
  const agentTools = document.querySelector<HTMLElement>("[data-testid='agent-tools']")!;

  expect(getComputedStyle(legacy).justifyContent).toBe("space-between");
  expect(getComputedStyle(legacyLabel).display).toBe("inline-flex");
  expect(getComputedStyle(legacyLabel).fontWeight).toBe("700");
  expect(getComputedStyle(agentTools).justifyContent).toBe("flex-end");
});
