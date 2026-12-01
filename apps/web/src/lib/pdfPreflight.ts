// 前端 pdf.js 预检：选中文件后在浏览器里取页数与加密状态，不渲染、不取文本。
// 服务端仍是最终校验（files.mjs 同版本 pdfjs），这里只是把「页数 / 加密」提前到选中瞬间。

let workerConfigured = false;

// PDF_ENCRYPTED / FILE_TYPE_INVALID 是文件的问题，页面进入红框态；
// PREFLIGHT_UNAVAILABLE 是预检基础设施本身没跑起来（chunk 加载不到、文件读不出），页面跳过预检交给服务端
type PreflightCode = "PDF_ENCRYPTED" | "FILE_TYPE_INVALID" | "PREFLIGHT_UNAVAILABLE";

// 用函数声明而非推断类型的箭头函数：TS 只对「声明返回 never 的函数」做不可达收窄，catch 里调它才算不正常退出
function coded(code: PreflightCode): never { throw Object.assign(new Error(code), { code }); }
const hasCode = (cause: unknown): cause is { code: string } =>
  typeof (cause as { code?: unknown } | null)?.code === "string";

export async function preflightPdf(file: File): Promise<{ pageCount: number }> {
  // 动态 import、worker 配置、读字节、建任务任一失败都不是文件的问题
  let task: import("pdfjs-dist").PDFDocumentLoadingTask;
  try {
    const pdfjs = await import("pdfjs-dist");
    if (!workerConfigured) {
      // worker 交给打包器（webpack）处理；若打包器拒绝此写法，回落到 public/ 静态文件
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
      workerConfigured = true;
    }
    const data = await file.arrayBuffer();
    // 非 PDF 字节会让 pdf.js 往 console 刷一串解析告警；结果已映射成 FILE_TYPE_INVALID，只保留错误级日志
    task = pdfjs.getDocument({ data, verbosity: pdfjs.VerbosityLevel.ERRORS });
  } catch {
    coded("PREFLIGHT_UNAVAILABLE");
  }
  try {
    const doc = await task.promise;
    // 服务端同款口径：空密码能打开的 owner-password 文档也算加密（files.mjs 以 getPermissions() !== null 拒绝）
    if (await doc.getPermissions() !== null) coded("PDF_ENCRYPTED");
    return { pageCount: doc.numPages };
  } catch (cause) {
    if (hasCode(cause)) throw cause;
    // 加密文档在 getDocument 阶段抛 PasswordException，与服务端口径一致
    const encrypted = cause instanceof Error && cause.name === "PasswordException";
    coded(encrypted ? "PDF_ENCRYPTED" : "FILE_TYPE_INVALID");
  } finally {
    // worker 可能已随文档一起销毁；释放失败不影响预检结果，也不能变成 unhandledRejection
    void task.destroy().catch(() => {});
  }
}
