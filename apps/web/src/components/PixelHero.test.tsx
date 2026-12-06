import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { PixelHero, PixelTemplatePreview } from "./PixelHero";

it("uses the real pixel hero and full portrait stage in the template preview", () => {
  const { container } = render(<PixelTemplatePreview name="合成用户" role="开发者" intro="简短介绍" />);
  expect(container.querySelector(".pixel-world .pixel-hero .pixel-stage .pixel-portrait"))
    .toHaveAttribute("src", "/pixel-world-base.svg");
  expect(screen.getByRole("heading", { name: "合成用户" })).toBeInTheDocument();
  expect(screen.getByText("简短介绍")).toBeInTheDocument();
  expect(container.querySelector(".proof-snapshot-avatar")).toBeNull();
  expect(screen.queryByText("精选项目")).toBeNull();
});

it("uses the gaze layer for personal portraits and retains a default fallback", () => {
  const view=render(<PixelHero name="合成用户" role="" intro="" defaultPortraitUrl="data:image/svg+xml,test"
    artwork={{assetUrl:"/api/hero-assets/12345678-1234-1234-1234-123456789012",styleId:"pixel-halfbody-v1",alt:"个人像素头像"}}/>);
  expect(view.container.querySelector("canvas.pixel-gaze-overlay")).toBeInTheDocument();
  expect(screen.getByRole("img",{name:"个人像素头像"})).toBeInTheDocument();
});

it("displays the embedded personal portrait in an offline HTML export", () => {
  const src = "data:image/png;base64,iVBORw0KGgo=";
  render(<PixelHero name="合成用户" role="" intro="" defaultPortraitUrl="data:image/svg+xml,test"
    artwork={{assetUrl:src,styleId:"pixel-halfbody-v1",alt:"个人像素头像"}} />);
  expect(screen.getByRole("img", {name:"个人像素头像"})).toHaveAttribute("src", src);
  expect(screen.queryByRole("img", {name:"像素世界风默认角色"})).toBeNull();
});

it("模板样张的首屏标题带 Personal Portfolio 像素副标题", () => {
  render(<PixelTemplatePreview name="合成用户" role="开发者" intro="简短介绍" />);
  const en = screen.getByRole("heading", { level: 1 }).nextElementSibling!;
  expect(en.textContent).toBe("Personal Portfolio");
  expect(en.className).toContain("pixel-en");
});

it('loads the same live pixel font in the picker and updates glyphs with the displayed name',()=>{
  const {rerender,unmount}=render(<PixelTemplatePreview name="林予安" role="开发者" intro="简短介绍"/>);
  const fontStyles=()=>Array.from(document.head.querySelectorAll('style')).filter(style=>style.textContent?.includes('/api/pixel-font?text='));
  expect(fontStyles()).toHaveLength(1);
  expect(decodeURIComponent(fontStyles()[0].textContent!)).toContain('林');
  rerender(<PixelTemplatePreview name="苏靖棠" role="开发者" intro="简短介绍"/>);
  expect(fontStyles()).toHaveLength(1);
  expect(decodeURIComponent(fontStyles()[0].textContent!)).toContain('靖');
  unmount();expect(fontStyles()).toHaveLength(0);
});
