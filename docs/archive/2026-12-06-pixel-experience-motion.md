# Pixel World 半屏经历开场 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 在实习／工作经历前加入紧凑、可跳过的原创像素大脑开场，并将经历组织为可定位的存档节点。

**Architecture:** 新增 PixelWorkExperience 组件，复用现有条目渲染与确认数据。滚动只驱动量化的 CSS 变量，不锁定滚动；工作节点通过按钮和阅读位置更新当前状态。共享纯函数放在 pixelMotion，样式独立导入并加入离线导出。

**Tech Stack:** React / TypeScript / CSS / 原创代码绘制的像素 SVG。

**Spec:** 本文件的设计范围；用户已选择紧凑半屏开场并授权制作首版效果。

## 设计范围与约束

- 基于 8402275e199177b1ed5a195908dd72539265523e，在 codex/pixel-experience-motion 独立工作区开发。
- 大脑场景桌面约半屏、手机约 260px，粉色脑叶与现有荧光绿轨道呼应；分开后露出“想法，在实践中生长”。
- 节点可定位、自动高亮，所有经历正文保持可读；不新增事实、评分或关联，不改变作者模块和条目顺序。
- 预览容器和整页滚动均可用；减弱动态时静态展开，内容与按钮完整。
- 第一版以大脑开场和工作经历为完整交互单元；音控、公开简历下载属于后续独立资产与交付设计。
- 无照片、无日期、单条、长标题、长正文均能展示；无工作经历时不显示开场。

## Review Focus

- 嵌套预览容器滚动时进度计算正确。
- 切换配置、删除当前条目后选择状态有效。
- 小屏无横向溢出，焦点和正文不被浮层遮挡。
- 减弱动态和缺失浏览器观察 API 时内容仍可达。
- 离线 HTML 内嵌新样式，跳转不覆盖分享令牌。

## Task 1: 半屏开场与经历存档

**Files:** 新建 components/PixelWorkExperience.tsx、对应 CSS 与测试；修改 PixelWorldPage、pixelMotion 及 export.mjs。

**Interfaces:** brainRevealProgress(top,height,viewportHeight): number；PixelWorkExperience 接收 items、title、renderEntry，复用现有 PixelEntry。

- [x] 添加失败测试：进度边界、工作专属开场、顺序、定位、状态失效和减弱动态。
- [x] 验证失败来自缺失行为。
- [x] 实现原创脑叶、量化滚动、节点定位和响应式样式，接入导出。
- [x] 运行 npm test、npm run build；涉及导出服务时运行 npm run test:payment。
- [x] 浏览器验证桌面、手机、预览容器、减弱动态和离线点击；独立代码审查。
- [x] 提交简体中文 commit，保留 codex 分支与工作区供用户查看，不合并 noodle。

## 验证结果

- 基线 658 项；最终 `npm test` 666 项通过，`npm run build` 通过。
- 使用一次性 PostgreSQL 测试容器执行 `npm run test:payment`，178 项通过，容器已清理。
- Chrome 验证 1600px / 390px / 320px、嵌套预览、减弱动态、跳过按钮完整点击区域、键盘定位、超高经历开头及离线导出。
- 独立审查的三项问题均已修复：跳过按钮被涟漪样式覆盖、卡片间隙高亮回跳、超高卡片居中导致开头不可见。测试先失败再通过。
