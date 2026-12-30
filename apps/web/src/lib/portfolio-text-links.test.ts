import { describe, expect, it } from "vitest";
import { portfolioTextExcerpt, portfolioTextLinks } from "./portfolio-text-links";

describe("作品集正文网址", () => {
  it("separates adjacent links and Chinese punctuation while preserving URL paths, queries and fragments", () => {
    const text = "主页：https://demo.github.io/my-portfolio/。仓库见https://github.com/demo/repo，文档（www.example.com/中文_(v2)?a=1&b=2#安装）；镜像：github.com/demo/fork。";
    expect(portfolioTextLinks(text).map(link => [text.slice(link.start, link.end), link.href])).toEqual([
      ["https://demo.github.io/my-portfolio/", "https://demo.github.io/my-portfolio/"],
      ["https://github.com/demo/repo", "https://github.com/demo/repo"],
      ["www.example.com/中文_(v2)?a=1&b=2#安装", "https://www.example.com/中文_(v2)?a=1&b=2#安装"],
      ["github.com/demo/fork", "https://github.com/demo/fork"],
    ]);
  });

  it("only turns valid web addresses into links", () => {
    const text = "联系 dev@example.com，附件 README.md。ftp://example.org/files javascript:alert(1) https://user:pass@example.org/a https://example.org/%zz HTTPS://Example.org/Valid";
    expect(portfolioTextLinks(text).map(link => link.href)).toEqual(["https://Example.org/Valid"]);
  });

  it("keeps complete URLs when abbreviating pixel project rows or introductions", () => {
    const url = "https://example.org/repo?version=long#readme";
    const text = "🛠 " + url;
    expect(portfolioTextExcerpt(text, 25)).toBe(text);
    const excerpt = portfolioTextExcerpt(text + " 查看项目说明", 25);
    expect(excerpt).toBe(text + "…");
    expect(portfolioTextLinks(excerpt).map(link => link.href)).toEqual([url]);
    expect(portfolioTextExcerpt("🛠项目说明", 3)).toBe("🛠项目…");
  });
});
