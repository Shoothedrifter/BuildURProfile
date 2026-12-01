"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { TemplateId } from "../../../../packages/contracts/src/config";
import { demoTemplates } from "../demo/showcaseDemo";
import { HomeEngagement } from "./HomeEngagement";
import "./LaunchPage.css";

type LaunchPageProps = {
  projectCount: number;
  onProjects: () => void;
  onSample: () => void;
  onLegacyParse: () => void;
};

const navigation = [
  { target: "features", label: "了解功能" },
  { target: "design", label: "作品集样例" },
  { target: "tips", label: "温馨提示" }
] as const;

const fragments = ["产品体验设计师", "城市通勤服务", "用户研究", "交互原型", "让复杂变简单", "Figma / Design", "项目经历", "你的下一种可能"];

// 文案照设计稿功能区
const features = [
  { title: "AI智能解析", description: "智能识别基本信息、教育背景、实习经历、项目经历、校园经历等模块。" },
  { title: "模块化补充", description: "每段经历单独成条，可补充作品集链接、文字说明、相应图片，让经历更加生动。" },
  { title: "挑选网站风格", description: "根据内容类型和个人偏好选择网页风格，让版式服务于你的表达。" },
  { title: "一键发布", description: "预览后可自由编辑，一键发布生成专属链接，随时分享给身边的人，手机和桌面轻松浏览。" }
];

// 四步流程文案照设计稿 .process-timeline
const steps = ["上传 PDF", "确认内容", "选择风格", "预览发布"];

// 文案照设计稿温馨提示区；第 3 条与当前服务端保存 30 天的策略不符，产品确认前照抄设计稿原文
const tips = [
  { title: "免费试用", description: "新用户可以免费试用一次，对作品不满意不收费。" },
  { title: "按次购买", description: "一键发布生成专属网站链接算一次，按次购买即可。" },
  { title: "数据安全", description: "用户的简历只保存在用户的浏览器中，我们的服务器不进行保存，平台在使用过程中不会泄露个人信息。" }
];

function clamp(value: number, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}

function FeatureOverview() {
  const cards = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const list = cards.current;
    const motion = window.matchMedia?.("(prefers-reduced-motion: no-preference)");
    if (!list || !motion?.matches || !("IntersectionObserver" in window)) return;
    const items = Array.from(list.children) as HTMLElement[];
    // 设计稿：首张卡进入视口 20% 后逐张入场，只播一次
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      if (!motion.matches) return;
      items.forEach((item, index) => item.animate(
        [
          { opacity: 0, transform: "translateY(12px) scale(.98)" },
          { opacity: 1, transform: "translateY(0) scale(1)" }
        ],
        { duration: 280, delay: index * 65, easing: "cubic-bezier(.16, 1, .3, 1)", fill: "backwards" }
      ));
    }, { threshold: .2 });
    observer.observe(items[0]!);
    return () => observer.disconnect();
  }, []);

  return <section className="journey-features" id="features" aria-labelledby="journey-features-title">
    <h2 id="journey-features-title">不是套模板，而是重新组织你的故事。</h2>
    <ol className="journey-feature-grid" role="list" ref={cards}>
      {features.map(({ title, description }, index) => <li key={title}>
        <span className="journey-feature-number">{String(index + 1).padStart(2, "0")}</span>
        <h3>{title}</h3>
        <p>{description}</p>
      </li>)}
    </ol>
  </section>;
}

function IntroScene() {
  return <section className="journey-scene" id="intro" aria-labelledby="journey-title">
    <div className="journey-stage journey-intro">
      <div className="journey-fragments" aria-hidden="true">
        {fragments.map(fragment => <span key={fragment}>{fragment}</span>)}
      </div>
      <div className="journey-title">
        <h1 id="journey-title">你的经历，<br />值得<em>被看见。</em></h1>
        <p>上传个人简历，自由补充板块细节，生成专属于你的动态网站，快来开启创作之旅吧~</p>
        {/* 设计稿 demo 里此按钮会展开示例流程；产品里与顶部按钮一样进入 /upload */}
        <a className="journey-hero-entry" href="/upload">开始制作作品集 →</a>
      </div>
      <div className="journey-assembled journey-paper" aria-label="由简历整理的作品集样张">
        <small>个人作品集</small>
        <h2>林予安</h2>
        <p className="journey-accent">产品体验设计师</p>
        <hr />
        <h3>用设计，让复杂变简单。</h3>
        <div className="journey-project-slip">
          <small>精选项目</small>
          <h3>城市通勤服务</h3>
          <p>从用户访谈到交互原型</p>
        </div>
        <h3>工作经历</h3>
        <p>出行服务团队 · 体验设计师</p>
        <hr />
        <p>Figma · 用户研究 · 交互设计</p>
      </div>
      <p className="journey-side-title journey-side-title--left" aria-hidden="true">从一份<br /><em>简历</em></p>
      <p className="journey-side-title journey-side-title--right" aria-hidden="true">到你的<br /><em>个人网站。</em></p>
      <div className="journey-intro-footer">
        <span>滚动探索，你的经历如何成为作品。</span>
        <a href="#features">继续向下 ↓</a>
      </div>
    </div>
  </section>;
}

function PortfolioSheet({ template }: { template?: (typeof demoTemplates)[number] }) {
  const colors = template
    ? { backgroundColor: template.background, color: template.foreground }
    : undefined;
  const portrait = template?.id === "cyber-creator-v1" ? "/cyber-neutral-print-anime.webp" :
    template?.id === "pixel-world-v1" ? "/pixel-world-base.svg" : null;

  return <div aria-hidden="true" className="journey-sheet" data-template={template?.id} style={colors}>
    <div className="journey-browser"><i /><i /><i /><span>林予安 / 作品集</span></div>
    <div className="journey-sheet-content">
      <div className="journey-web-hero">
        <div>
          <small>产品体验设计师</small>
          <strong>林予安</strong>
          <p>用设计，让复杂变简单。</p>
        </div>
        {portrait && <img width={64} height={86} src={portrait} alt="" />}
      </div>
      <div className="journey-sample-project">
        <div className="journey-route-card">
          <span>城市通勤</span>
          <strong>A → B</strong>
          <small>路线比较 · 交互原型</small>
        </div>
        <div>
          <small>精选项目</small>
          <h3>城市通勤服务</h3>
          <p>从站点访谈到换乘原型</p>
          <p><b>我的角色</b><br />研究 / 信息架构</p>
          <p><b>交付成果</b><br />用户旅程、交互原型</p>
        </div>
      </div>
      <div className="journey-web-footer">关于我 · 更多作品 · 联系方式</div>
    </div>
  </div>;
}

function ComparisonScene({ onSample }: { onSample: () => void }) {
  // 首页对比场景默认选中暖调马卡龙，与 demo 默认草稿同步。
  const [templateId, setTemplateId] = useState<TemplateId>("warm-macaron-v1");
  const [reveal, setReveal] = useState(65);
  const template = demoTemplates.find(option => option.id === templateId);

  return <section className="journey-comparison" id="design" aria-labelledby="journey-design-title">
    {/* 标题块照设计稿 .design-title：eyebrow 与 h2 同一块内排列，不吃 flex 间距 */}
    <div className="journey-comparison-title">
      <small>作品集样例 · 网站风格</small>
      <h2 id="journey-design-title">同一份经历，<em>你的表达。</em></h2>
    </div>
    <div className="journey-comparison-frame">
      <PortfolioSheet />
      <div className="journey-comparison-overlay" style={{ clipPath: `inset(0 ${100 - reveal}% 0 0)` }}>
        <PortfolioSheet template={template} />
      </div>
      <div className="journey-divider" style={{ left: `${reveal}%` }} aria-hidden="true"><span>↔</span></div>
    </div>
    {/* 控件组照设计稿 .design-controls：滑杆与模板按钮之间 12px，与上方对比框之间 14px */}
    <div className="journey-comparison-controls">
      <label className="journey-range">
        <span>拖动对比</span>
        <input type="range" aria-label="样式对比滑杆" min={0} max={100} value={reveal}
          onChange={event => setReveal(event.currentTarget.valueAsNumber)} />
      </label>
      <div className="journey-template-options" aria-label="样例模板">
        {demoTemplates.map(option => <button type="button" key={option.id} className="journey-button"
          aria-pressed={option.id === templateId} onClick={() => setTemplateId(option.id)}>{option.name}</button>)}
      </div>
    </div>
    <p className="journey-comparison-caption">切换风格，内容保留。<br />拖动滑杆，比较前后效果。</p>
    <div className="journey-comparison-actions">
      <button type="button" className="journey-link" onClick={onSample}>查看完整作品集样例</button>
    </div>
  </section>;
}

// 简历纸内容照设计稿 #inspect
function EvidenceContent() {
  return <div className="journey-evidence-content">
    <small>个人作品集</small>
    <h3 className="journey-evidence-name">林予安</h3>
    <p>产品体验设计师</p>
    <hr />
    <h3>城市通勤服务</h3>
    <p>通过站点访谈与换乘任务测试，梳理通勤信息层级，完成路线比较交互原型。</p>
    <h4>我的角色与过程</h4>
    <p>访谈 → 信息架构 → 原型验证</p>
    <p>负责研究计划、流程设计和可交互原型。</p>
    <h4>成果与作品链接</h4>
    <p>Figma / 用户研究 / 信息架构<br />lin@example.com</p>
  </div>;
}

function EvidenceScene() {
  const card = useRef<HTMLDivElement>(null);
  const lens = useRef<HTMLDivElement>(null);
  const point = useRef<{ x: number; y: number } | null>(null);
  const [pinned, setPinned] = useState(false);
  const placeLens = (x: number, y: number) => {
    if (!card.current || !lens.current) return;
    const { width, height } = card.current.getBoundingClientRect();
    const radius = lens.current.offsetWidth / 2;
    const next = { x: clamp(x, radius, width - radius), y: clamp(y, radius, height - radius) };
    point.current = next;
    card.current.style.setProperty("--lens-x", `${next.x}px`);
    card.current.style.setProperty("--lens-y", `${next.y}px`);
  };

  useEffect(() => {
    const onResize = () => {
      if (!card.current) return;
      const { width, height } = card.current.getBoundingClientRect();
      // 初始镜心照设计稿：落在「城市通勤服务」标题上
      placeLens(width * .18, height * .35);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const track = (event: PointerEvent<HTMLDivElement>) => {
    if (pinned || event.pointerType === "touch") return;
    const bounds = event.currentTarget.getBoundingClientRect();
    placeLens(event.clientX - bounds.left, event.clientY - bounds.top);
  };
  const moveWithKeyboard = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!point.current) return;
    const { x, y } = point.current;
    const delta = 24;
    switch (event.key) {
      case "ArrowUp": placeLens(x, y - delta); break;
      case "ArrowRight": placeLens(x + delta, y); break;
      case "ArrowDown": placeLens(x, y + delta); break;
      case "ArrowLeft": placeLens(x - delta, y); break;
      default: return;
    }
    event.preventDefault();
  };

  return <section className="journey-evidence" id="check" aria-labelledby="journey-evidence-title">
    <div className="journey-copy">
      <h2 id="journey-evidence-title">四步开启<br /><em>创作之旅</em></h2>
      <ol className="journey-timeline">{steps.map(step => <li key={step}>{step}</li>)}</ol>
      <p className="journey-lens-help" id="journey-lens-help">移动鼠标或用方向键查看细节，点击按钮固定放大镜。</p>
    </div>
    <div className="journey-inspect journey-paper" ref={card} onPointerMove={track}>
      <EvidenceContent />
      <div className="journey-lens" aria-hidden="true" ref={lens}><EvidenceContent /></div>
      <button className="journey-button journey-lens-toggle" type="button" aria-pressed={pinned}
        aria-describedby="journey-lens-help" onKeyDown={moveWithKeyboard} onClick={() => setPinned(value => !value)}>
        固定放大镜
      </button>
    </div>
    <details className="journey-evidence-details journey-paper">
      <summary>查看项目细节</summary>
      <EvidenceContent />
    </details>
  </section>;
}

function Tips() {
  return <section className="journey-tips" id="tips" aria-labelledby="journey-tips-title">
    <div>
      <h2 id="journey-tips-title">温馨提示</h2>
      <p>了解免费试用、发布计费与简历保存方式。</p>
    </div>
    <ol className="journey-tips-list" role="list">
      {tips.map(({ title, description }) => <li key={title}>
        <h3>{title}</h3>
        <p>{description}</p>
      </li>)}
    </ol>
  </section>;
}

export function LaunchPage({ projectCount, onProjects, onSample, onLegacyParse }: LaunchPageProps) {
  const root = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState("");

  useEffect(() => {
    const home = root.current;
    if (!home) return;
    const intro = home.querySelector<HTMLElement>("#intro");
    const sections = Array.from(home.querySelectorAll<HTMLElement>("#features, #design, #tips"));
    let frame = 0;
    let done: boolean | undefined;
    const paint = () => {
      frame = 0;
      const height = window.innerHeight;
      if (intro) {
        // 滚动进度只驱动 Hero 舞台（0 → 1）
        const { top, height: sceneHeight } = intro.getBoundingClientRect();
        const progress = clamp(-top / Math.max(1, sceneHeight - height));
        intro.style.setProperty("--journey-progress", String(progress));
        // 标题在进度 ≥ .5 时完全淡出，此时同步收掉 Hero 按钮，避免「看不见却能 Tab 到、能点到」
        const finished = progress >= .5;
        if (finished !== done) {
          done = finished;
          intro.toggleAttribute("data-journey-done", finished);
        }
      }
      const visible = sections.filter(section => section.getBoundingClientRect().top < height * .5).at(-1)?.id;
      setActive(visible ?? "");
    };
    const requestPaint = () => { if (!frame) frame = window.requestAnimationFrame(paint); };
    window.addEventListener("scroll", requestPaint, { passive: true });
    window.addEventListener("resize", requestPaint);
    requestPaint();
    return () => {
      window.removeEventListener("scroll", requestPaint);
      window.removeEventListener("resize", requestPaint);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  return <div className="journey-home" ref={root}>
    <header className="journey-header">
      <div className="journey-header-brand">
        <a className="journey-brand" href="#intro" aria-label="返回 BuildURProfile 首页顶部">
          <img src="/logo.png" width={94} height={49} alt="BuildURProfile" />
        </a>
        <HomeEngagement />
      </div>
      <nav aria-label="首页导航">
        {navigation.map(({ target, label }) => <a key={target} href={`#${target}`}
          aria-current={active === target ? "location" : undefined}>{label}</a>)}
      </nav>
      <div className="journey-header-actions">
        <button type="button" className="journey-button" onClick={onProjects}
          aria-label={`我的项目，共 ${projectCount} 个`}>我的项目</button>
        <a className="journey-button journey-button--primary" href="/upload">开始制作 →</a>
      </div>
    </header>

    <main>
      <IntroScene />
      <FeatureOverview />
      <ComparisonScene onSample={onSample} />
      <EvidenceScene />
      <Tips />
    </main>

    <footer className="journey-footer">
      <a href="#intro">BuildURProfile</a>
      <span>让你的经历被看见。</span>
      <button type="button" className="journey-footer-legacy" onClick={onLegacyParse}>使用浏览器解析（兼容）</button>
    </footer>
  </div>;
}

export type { LaunchPageProps };
