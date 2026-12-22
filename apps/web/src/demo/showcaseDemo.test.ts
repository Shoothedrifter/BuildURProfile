import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RESUME_KINDS } from "../../../../packages/contracts/src/resume-v2.mjs";
import { validPublicResume } from "../../../../packages/contracts/src/public-resume.mjs";
import { awardMetadata } from "../lib/pixelAwards";
import { createDemoShowcaseConfig, resolveSampleImage } from "./showcaseDemo";
import { demoTemplates } from "./templates";

describe("sample showcase", () => {
  // 样例是虚构人物林予安的完整简历：三个模板共用同一份内容，模块齐全才能看出各模板的版式差异
  it("builds the fictional 林予安 portfolio with every resume module for each template", () => {
    for (const { id } of demoTemplates) {
      const config = createDemoShowcaseConfig(id);
      expect(config.templateId).toBe(id);
      expect(config.content.profile.name).toBe("林予安");
      expect(config.content.resume.sections.map(section => section.kind)).toEqual([...RESUME_KINDS]);
      expect(config.content.projects.map(project => project.title)).toEqual(["城市通勤服务", "无障碍阅读组件库"]);
      expect(validPublicResume(config.publicResume)).toBe(true);
      expect(config.publicResume?.filename).toBe("林予安-示例简历.pdf");
    }
  });

  // 条目配图走仓库内置的静态插图，解析器指到的文件必须真实存在
  it("illustrates the entries with bundled sample images", () => {
    // 仓库根的判断与服务端导出模块一致：从仓库根或 apps/web 运行都能定位到静态资源目录
    const repoRoot = existsSync(join(process.cwd(), "packages/contracts/package.json")) ? process.cwd() : resolve(process.cwd(), "../..");
    const publicDir = join(repoRoot, "apps/web/public");
    const ids = new Set<string>();
    for (const { id } of demoTemplates) {
      for (const section of createDemoShowcaseConfig(id).content.resume.sections)
        for (const item of section.items) for (const image of item.supplement.images) ids.add(image.imageId);
    }
    expect(ids.size).toBeGreaterThan(0);
    for (const id of ids) {
      const src = resolveSampleImage(id);
      expect(src).toMatch(/^\/sample\/[a-z-]+\.svg$/);
      expect(existsSync(join(publicDir, src)), src).toBe(true);
    }
    // 非样例图片沿用真实作品的会话资产地址
    expect(resolveSampleImage("user-upload")).toBe("/api/showcase-media/user-upload");
  });

  it("provides supplement examples for all seven portfolio content modules", () => {
    const kinds = ["education", "workExperience", "projects", "awards", "campusExperience", "skills", "other"];
    for (const { id } of demoTemplates) {
      const sections = createDemoShowcaseConfig(id).content.resume.sections;
      for (const kind of kinds) {
        const entries = sections.find(section => section.kind === kind)!.items;
        for (const entry of entries) {
          expect(entry.supplement.text.trim(), `${id}: ${entry.itemId}`).not.toBe("");
          expect(entry.supplement.images.length, `${id}: ${entry.itemId}`).toBeGreaterThan(0);
        }
      }
      for (const kind of ["awards", "skills", "other"]) {
        expect(sections.find(section => section.kind === kind)!.items.some(entry => entry.supplement.links.length > 0)).toBe(true);
      }
    }
  });

  // 像素模板的技能工具箱一条技能占一个格子：只有一格时没有可切换的内容，每格都要带说明与材料
  it("fills the skill toolbox with several named skills", () => {
    const skills = createDemoShowcaseConfig("pixel-world-v1").content.resume.sections.find(section => section.kind === "skills");
    expect(skills?.items.length).toBeGreaterThanOrEqual(4);
    const titles = skills?.items.map(item => item.title) ?? [];
    expect(new Set(titles).size).toBe(titles.length);
    for (const item of skills?.items ?? []) {
      expect(item.title).not.toBe("");
      expect(item.details).not.toBe("");
      expect(item.facts.length).toBeGreaterThan(0);
    }
  });

  // 像素模板的荣誉奖项是档案柜：堆叠窗口、切换和级别筛选都要有足够多的记录可切，
  // 级别只认原文明示的字样，年份只在唯一时显示
  it("fills the award archive with dated records across several levels", () => {
    const awards = createDemoShowcaseConfig("pixel-world-v1").content.resume.sections.find(section => section.kind === "awards");
    const items = awards?.items ?? [];
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(new Set(items.map(item => item.itemId)).size).toBe(items.length);
    const levels = new Set(items.flatMap(item => awardMetadata(item).levels));
    expect(levels.size).toBeGreaterThanOrEqual(3);
    for (const item of items) {
      expect(item.title).not.toBe("");
      expect(item.details).not.toBe("");
      expect(awardMetadata(item).year).toMatch(/^\d{4}$/);
    }
  });
});
