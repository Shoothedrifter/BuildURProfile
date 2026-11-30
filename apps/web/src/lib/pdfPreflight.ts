// 前端 pdf.js 预检：选中文件后在浏览器里取页数与加密状态，不渲染、不取文本。
// 服务端仍是最终校验（files.mjs 同版本 pdfjs），这里只是把「页数 / 加密」提前到选中瞬间。

let workerConfigured = false;

type PreflightCode = "PDF_ENCRYPTED" | "FILE_TYPE_INVALID";

export async function preflightPdf(file: File): Promise<{ pageCount: number }> {
  const pdfjs = await import("pdfjs-dist");
  if (!workerConfigured) {
    // worker 交给打包器处理；Turbopack 若拒绝此写法，回落到 public/ 静态文件
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
    workerConfigured = true;
  }
  const data = await file.arrayBuffer();
  const task = pdfjs.getDocument({ data });
  try {
    const doc = await task.promise;
    return { pageCount: doc.numPages };
  } catch (cause) {
    // 加密文档在 getDocument 阶段就抛 PasswordException，与服务端口径一致
    const encrypted = cause instanceof pdfjs.PasswordException
      || (cause as { name?: string } | null)?.name === "PasswordException";
    const code: PreflightCode = encrypted ? "PDF_ENCRYPTED" : "FILE_TYPE_INVALID";
    throw Object.assign(new Error(code), { code });
  } finally {
    void task.destroy();
  }
}
