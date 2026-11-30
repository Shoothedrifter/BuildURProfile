import { afterEach, expect, it, vi } from "vitest";
import { resumeApi } from "./resumeApi";

// 用最小假 XHR 模拟服务端的上传拒绝响应，验证 reject 是否带上了 errorCode
function stubUpload(status: number, body: string) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ csrfToken: "t" }) }));
  vi.stubGlobal("XMLHttpRequest", class {
    upload = { onprogress: null as unknown };
    status = 0;
    responseText = "";
    onload!: () => void;
    onerror!: () => void;
    open() { /* noop */ }
    setRequestHeader() { /* noop */ }
    send() { this.status = status; this.responseText = body; this.onload(); }
  });
}
afterEach(() => vi.unstubAllGlobals());

it("carries the server errorCode on an upload rejection so the page can explain it", async () => {
  stubUpload(413, JSON.stringify({ errorCode: "FILE_TOO_LARGE", error: "FILE_TOO_LARGE" }));
  await expect(resumeApi.upload(new File(["%PDF"], "a.pdf", { type: "application/pdf" })))
    .rejects.toMatchObject({ message: "FILE_TOO_LARGE", code: "FILE_TOO_LARGE" });
});

it("keeps the generic message when the rejection body is not JSON", async () => {
  stubUpload(500, "<html>bad gateway</html>");
  await expect(resumeApi.upload(new File(["%PDF"], "a.pdf", { type: "application/pdf" })))
    .rejects.toMatchObject({ message: "上传失败，请重试。" });
});
