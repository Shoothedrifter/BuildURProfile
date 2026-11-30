import { afterEach, expect, it, vi } from "vitest";
import { preflightPdf } from "./pdfPreflight";

// jsdom 没有 Web Worker，Node 下直接 import pdfjs-dist 也会因缺少 canvas / DOMMatrix 炸掉：整体 mock。
// vi.mock 工厂会提升到 import 之前，引用的 mock 变量必须用 vi.hoisted 声明
const { getDocument, PasswordException } = vi.hoisted(() => ({
  getDocument: vi.fn(),
  PasswordException: class PasswordException extends Error { name = "PasswordException"; }
}));
vi.mock("pdfjs-dist", () => ({
  getDocument: (options: unknown) => getDocument(options),
  GlobalWorkerOptions: { workerSrc: "" },
  PasswordException
}));
afterEach(() => getDocument.mockReset());

// 模拟 PDFDocumentLoadingTask：真正的页数在 promise 里
function stubDocument(outcome: { numPages: number } | Error) {
  const destroy = vi.fn(async () => undefined);
  getDocument.mockReturnValue({ promise: outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome), destroy });
  return destroy;
}

it("returns the page count for a readable PDF and releases the worker task", async () => {
  const destroy = stubDocument({ numPages: 3 });
  await expect(preflightPdf(new File(["%PDF-1.7 synthetic"], "a.pdf", { type: "application/pdf" })))
    .resolves.toEqual({ pageCount: 3 });
  expect(destroy).toHaveBeenCalledTimes(1);
});

it("rejects with PDF_ENCRYPTED when the document needs a password", async () => {
  stubDocument(new PasswordException());
  const rejection = await preflightPdf(new File(["%PDF"], "a.pdf")).catch((error: unknown) => error);
  expect(rejection).toMatchObject({ code: "PDF_ENCRYPTED" });
});

it("rejects with FILE_TYPE_INVALID when the bytes are not a PDF", async () => {
  stubDocument(new Error("Invalid PDF structure"));
  const rejection = await preflightPdf(new File(["not a pdf"], "a.pdf")).catch((error: unknown) => error);
  expect(rejection).toMatchObject({ code: "FILE_TYPE_INVALID" });
});
