import { afterEach, expect, it, vi } from "vitest";
import { preflightPdf } from "./pdfPreflight";

// jsdom 没有 Web Worker，Node 下直接 import pdfjs-dist 也会因缺少 canvas / DOMMatrix 炸掉：整体 mock。
// vi.mock 工厂会提升到 import 之前，引用的 mock 变量必须用 vi.hoisted 声明
const { getDocument, PasswordException, workerSrcSets, pdfjsFactory } = vi.hoisted(() => {
  const workerSrcSets = { count: 0 };
  const getDocument = vi.fn();
  const PasswordException = class PasswordException extends Error { name = "PasswordException"; };
  // 用 setter 计数 workerSrc 的赋值次数，验证只配置一次
  const GlobalWorkerOptions = {
    get workerSrc() { return ""; },
    set workerSrc(_value: string) { workerSrcSets.count++; }
  };
  const pdfjsFactory = () => ({ getDocument: (options: unknown) => getDocument(options), GlobalWorkerOptions, PasswordException });
  return { getDocument, PasswordException, workerSrcSets, pdfjsFactory };
});
vi.mock("pdfjs-dist", () => pdfjsFactory());
afterEach(() => getDocument.mockReset());

// 模拟 PDFDocumentLoadingTask：真正的页数在 promise 里；getPermissions 返回 null 表示没有 owner password（与服务端同口径）
function stubDocument(outcome: { numPages: number; permissions?: Set<number> } | Error) {
  const destroy = vi.fn(async () => undefined);
  const doc = outcome instanceof Error ? outcome : {
    numPages: outcome.numPages,
    getPermissions: async () => outcome.permissions ?? null
  };
  getDocument.mockReturnValue({ promise: outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(doc), destroy });
  return destroy;
}

// 重新加载被测模块：workerConfigured 是模块级状态；doMock 不提升，只影响接下来的动态 import，每次都重新注册工厂
async function freshPreflight(factory: () => object = pdfjsFactory) {
  vi.resetModules();
  vi.doMock("pdfjs-dist", factory);
  return import("./pdfPreflight");
}

const synthetic = () => new File(["%PDF-1.7 synthetic"], "a.pdf", { type: "application/pdf" });

it("returns the page count for a readable PDF and releases the worker task", async () => {
  const destroy = stubDocument({ numPages: 3 });
  await expect(preflightPdf(synthetic())).resolves.toEqual({ pageCount: 3 });
  expect(destroy).toHaveBeenCalledTimes(1);
});

it("rejects with PDF_ENCRYPTED when the document needs a password", async () => {
  const destroy = stubDocument(new PasswordException());
  const rejection = await preflightPdf(synthetic()).catch((error: unknown) => error);
  expect(rejection).toMatchObject({ code: "PDF_ENCRYPTED" });
  expect(destroy).toHaveBeenCalledTimes(1);
});

it("rejects with PDF_ENCRYPTED when an owner password still restricts the document", async () => {
  // 空密码能打开的 owner-password 文档在 getDocument 阶段不抛；服务端以 getPermissions() !== null 拒绝，前端预检必须同口径
  const destroy = stubDocument({ numPages: 3, permissions: new Set([1]) });
  const rejection = await preflightPdf(synthetic()).catch((error: unknown) => error);
  expect(rejection).toMatchObject({ code: "PDF_ENCRYPTED" });
  expect(destroy).toHaveBeenCalledTimes(1);
});

it("rejects with FILE_TYPE_INVALID when the bytes are not a PDF", async () => {
  const destroy = stubDocument(new Error("Invalid PDF structure"));
  const rejection = await preflightPdf(new File(["not a pdf"], "a.pdf")).catch((error: unknown) => error);
  expect(rejection).toMatchObject({ code: "FILE_TYPE_INVALID" });
  expect(destroy).toHaveBeenCalledTimes(1);
});

it("rejects with PREFLIGHT_UNAVAILABLE when the pdf.js chunk cannot load", async () => {
  // 模拟部署后旧标签页：pdf.js chunk 已失效，动态 import 失败
  const { preflightPdf: fresh } = await freshPreflight(() => { throw new Error("Chunk load error"); });
  const rejection = await fresh(synthetic()).catch((error: unknown) => error);
  // 预检基础设施失败不是文件的问题：带独立 code，让页面跳过预检交给服务端
  expect(rejection).toMatchObject({ code: "PREFLIGHT_UNAVAILABLE" });
  expect(getDocument).not.toHaveBeenCalled();
});

it("configures the worker URL once across calls", async () => {
  workerSrcSets.count = 0;
  const { preflightPdf: fresh } = await freshPreflight();
  stubDocument({ numPages: 2 });
  await fresh(synthetic());
  await fresh(synthetic());
  expect(getDocument).toHaveBeenCalledTimes(2);
  expect(workerSrcSets.count).toBe(1);
});
