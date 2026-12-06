"use client";

import { useEffect, useRef, useState } from "react";
import { resumeApi } from "../lib/resumeApi";
import { preflightPdf } from "../lib/pdfPreflight";
import { ProofButton, ProofCard, StepHeader } from "./BuilderChrome";

const savedResumeKey = "burp-agent-resume-id";
const savedFileKey = "burp-agent-file-id";

// 解析阶段 → 四步列表里「正在进行」的步骤号（首行「已上传」恒为完成）
const STAGE_STEP: Record<string, 1 | 2 | 3> = {
  queued: 1, validate_source: 1, extract_layout: 1, ocr_pages: 1,
  classify_sections: 2, map_design_modules: 2, split_items: 2, format_items: 2,
  verify_evidence: 3, complete_draft: 3
};
// 第 4 步对应 Agent 的 verify_evidence / complete_draft：解析页已不逐条显示原文摘录，这里只说「核对原文依据」
const PARSE_STEPS = ["已上传", "文本提取完成", "AI 正在按模块整理", "核对原文依据"] as const;

// 服务端错误码 → 用户可读文案（与后端 files.mjs 的上传校验一一对应）；
// 页数 / 体积两条由 rejectTitle 带上实际值，这里的旧句只作兜底
const REJECT_COPY: Record<string, string> = {
  FILE_TOO_LARGE: "文件超过 10MB。",
  PDF_PAGE_LIMIT: "页数超出限制（> 20 页）。",
  PDF_ENCRYPTED: "不支持加密 PDF，请解除密码后重新上传。",
  PDF_NO_TEXT: "这份 PDF 没有可提取文字。可主动尝试本机 OCR。",
  OCR_UNAVAILABLE: "本机 OCR 服务未安装，请联系管理员。",
  OCR_LANGUAGE_MISSING: "本机 OCR 缺少中文或英文语言包，请联系管理员。",
  OCR_TIMEOUT: "本机 OCR 处理超时，可重试。",
  OCR_NO_TEXT: "OCR 未能识别出文字，请检查 PDF 清晰度。",
  OCR_FAILED: "OCR 处理失败，可重试或更换 PDF。",
  FILE_TYPE_INVALID: "请选择 PDF 文件。",
  RATE_LIMITED: "操作太频繁，请稍后再试。"
};

// 前端预检结果：idle 空态 / checking 选中后检查中 / ok 可上传 / error 页数超限或不可读 /
// skipped 预检本身没跑起来（pdf.js chunk 加载不到等），不是文件的问题，放行上传交给服务端校验
type Check =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "ok"; pageCount: number }
  | { status: "skipped" }
  | { status: "error"; pageCount?: number; code: string };

// 拒绝主句：页数 / 体积带上实际值；没有实际值（服务端只给码）时退回不带 N 的句式；其他码查表
function rejectTitle(code: string, pageCount?: number, sizeMB?: string): string | undefined {
  if (code === "PDF_PAGE_LIMIT") {
    return pageCount ? `页数超出限制（${pageCount} 页 > 20 页）。` : REJECT_COPY.PDF_PAGE_LIMIT;
  }
  if (code === "FILE_TOO_LARGE") {
    return sizeMB ? `文件超过 10MB（${sizeMB}）。` : REJECT_COPY.FILE_TOO_LARGE;
  }
  return REJECT_COPY[code];
}

// 部分拒绝原因附带的解法句（不外链）
const REJECT_HINTS: Record<string, string> = {
  PDF_PAGE_LIMIT: "可以只导出包含经历的核心页面，或拆分后再上传。",
  FILE_TOO_LARGE: "可以压缩图片或拆分后再上传。"
};

// 文件本身不合格的校验码：只有这些才进入红框态；网络错误、限流等不是文件的问题，保留重试入口
const VALIDATION_CODES = new Set(["FILE_TOO_LARGE", "PDF_PAGE_LIMIT", "PDF_ENCRYPTED", "FILE_TYPE_INVALID"]);

export function ResumeUpload({ onParsingChange }: { onParsingChange?: (parsing: boolean) => void } = {}) {
  const [file, setFile] = useState<File | null>(null);
  const [fileId, setFileId] = useState<string | null>(null);
  const [resumeId, setResumeId] = useState<string | null>(null);
  const [pages, setPages] = useState<number | null>(null);
  const [emptyPages, setEmptyPages] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [stage, setStage] = useState<string | undefined>();
  const [progress, setProgress] = useState<number | undefined>();
  // 解析已用时（秒）：从首次拿到 stage 起算
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  // 记录最近一次失败的 errorCode，用于附带操作提示
  const [errorCode, setErrorCode] = useState("");
  const [ocrAvailable, setOcrAvailable] = useState(false);
  // 上传前披露的供应商名单：null = 尚未拿到 / 接口不可用，披露行退回不带名单的通用句
  const [providers, setProviders] = useState<string[] | null>(null);
  const [doneResumeId, setDoneResumeId] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>({ status: "idle" });
  // 拖拽高亮：用计数器而非布尔值，避免拖入子元素时 dragleave 误触发导致闪烁
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const sequence = useRef(0);
  // 预检序号：换了文件或移除后递增，让先选文件晚到的预检结果作废
  const preflightSeq = useRef(0);
  // 文件 input 常驻 DOM（拖拽框收起后也要能被「重新选择」打开）
  const inputRef = useRef<HTMLInputElement>(null);
  // 标记 resumeId 是否由本次页面会话的 start() 发起：
  // 会话内解析成功才自动进入编辑器；从编辑器返回（sessionStorage 恢复的已完成任务）只给手动入口，
  // 否则用户会被强制弹回编辑器、永远回不到上传页换新简历。
  const sessionStarted = useRef(false);

  useEffect(() => {
    const id = sessionStorage.getItem(savedResumeKey);
    const storedFileId = sessionStorage.getItem(savedFileKey);
    if (storedFileId) setFileId(storedFileId);
    if (id) setResumeId(id);
  }, []);

  useEffect(() => {
    if (!resumeId) return;
    const current = ++sequence.current;
    let timer: ReturnType<typeof setTimeout>;
    // 超时兜底 90s：Agent 正常 30–90s 完成，超过只提示不中断，刷新后仍可继续查看
    const deadline = Date.now() + 90_000;
    const poll = async () => {
      try {
        const next = await resumeApi.status(resumeId);
        if (current !== sequence.current) return;
        if (next.fileId) {
          setFileId(next.fileId);
          sessionStorage.setItem(savedFileKey, next.fileId);
        }
        setOcrAvailable(Boolean(next.ocrAvailable));
        if (next.status === "SUCCEEDED") {
          if (sessionStarted.current) {
            window.location.assign(`/editor/${encodeURIComponent(resumeId)}`);
            return;
          }
          setBusy(false);
          setStage(undefined);
          setDoneResumeId(resumeId);
          return;
        }
        if (["FAILED", "CANCELLED", "EXPIRED"].includes(next.status)) {
          setBusy(false);
          setStage(undefined);
          setErrorCode(next.errorCode ?? "");
          setError(next.errorCode && REJECT_COPY[next.errorCode]
            ? REJECT_COPY[next.errorCode]
            : `Agent 解析未完成（${next.errorCode ?? next.status}），可重试。`);
          return;
        }
        setBusy(true);
        setStatus("");
        setStage(next.stage ?? "queued");
        setProgress(next.progress ?? 0);
        if (Date.now() >= deadline) {
          setBusy(false);
          setStage(undefined);
          setError("解析仍在进行。刷新页面可继续查看，也可取消后重试。");
          return;
        }
        timer = setTimeout(poll, 1500);
      } catch (cause) {
        if (current === sequence.current) {
          setBusy(false);
          setStage(undefined);
          setError(cause instanceof Error ? cause.message : "查询解析进度失败。");
        }
      }
    };
    void poll();
    return () => { sequence.current++; clearTimeout(timer); };
  }, [resumeId]);

  // 回到空态：取消未完成的任务、清掉持久化 ID 与所有解析状态；同时作废在途预检，
  // 否则先选的文件晚到的预检结果会写进新文件的红框（同步校验分支不经过 preflightSeq）
  const resetFile = () => {
    if (resumeId) void resumeApi.cancel(resumeId).catch(() => {});
    sequence.current++;
    preflightSeq.current++;
    sessionStarted.current = false;
    sessionStorage.removeItem(savedResumeKey);
    sessionStorage.removeItem(savedFileKey);
    setFile(null); setFileId(null); setResumeId(null); setPages(null); setEmptyPages(0); setDoneResumeId(null);
    setStatus(""); setStage(undefined); setProgress(undefined); setError(""); setErrorCode(""); setOcrAvailable(false);
    setCheck({ status: "idle" });
  };

  const choose = (next: File | undefined) => {
    if (!next || busy) return;
    // 不是 PDF：文件选择器已限制类型，只有拖拽会走到这里；清掉上一份文件的状态再提示
    if (!next.name.toLowerCase().endsWith(".pdf") || next.type && next.type !== "application/pdf") {
      resetFile(); setError(REJECT_COPY.FILE_TYPE_INVALID); return;
    }
    // 同步校验超体积也走红框态：保留文件让拖拽框显示文件名与体积，和预检失败同一套呈现
    if (next.size > 10_000_000) {
      const sizeMB = `${(next.size / 1_048_576).toFixed(1)}MB`;
      resetFile(); setFile(next);
      setErrorCode("FILE_TOO_LARGE"); setError(rejectTitle("FILE_TOO_LARGE", undefined, sizeMB)!);
      setCheck({ status: "error", code: "FILE_TOO_LARGE" });
      return;
    }
    resetFile();
    setFile(next);
    // 前端预检：选中瞬间取页数与加密状态，不等上传；seq 守卫丢弃过期结果
    const seq = ++preflightSeq.current;
    setCheck({ status: "checking" });
    void preflightPdf(next).then(({ pageCount }) => {
      if (seq !== preflightSeq.current) return;
      if (pageCount > 20) {
        setErrorCode("PDF_PAGE_LIMIT"); setError(rejectTitle("PDF_PAGE_LIMIT", pageCount)!);
        // 页数留给红框的「文件名 · 体积 · N 页」
        setPages(pageCount);
        setCheck({ status: "error", pageCount, code: "PDF_PAGE_LIMIT" });
        return;
      }
      setPages(pageCount);
      setCheck({ status: "ok", pageCount });
    }, (cause: { code?: string } | null) => {
      if (seq !== preflightSeq.current) return;
      const code = cause?.code ?? "FILE_TYPE_INVALID";
      // 预检本身没跑起来：不提示、不进红框，让服务端做最终校验
      if (code === "PREFLIGHT_UNAVAILABLE") { setCheck({ status: "skipped" }); return; }
      setErrorCode(code); setError(rejectTitle(code) ?? REJECT_COPY.FILE_TYPE_INVALID);
      setCheck({ status: "error", code });
    });
  };

  // 移除文件回到空态：同时作废在途预检，避免它晚到后把 check 又写回去
  const remove = () => {
    if (busy) return;
    preflightSeq.current++;
    setFile(null); setPages(null); setCheck({ status: "idle" });
    setError(""); setErrorCode("");
  };

  const start = async (ocrRequested = false) => {
    if (busy || (!file && !fileId)) return;
    if (resumeId) setResumeId(null);
    sessionStarted.current = true;
    setBusy(true); setError(""); setErrorCode("");
    // 上传成功后再失败（parse 阶段）不算校验失败：fileId 已有，走「重新解析原 PDF」路径
    let uploaded = false;
    try {
      let id = fileId;
      if (!id) {
        setStatus("正在上传 PDF：0%");
        const uploadedResult = await resumeApi.upload(file!, (percent) => setStatus(`正在上传 PDF：${percent}%`));
        id = uploadedResult.fileId;
        uploaded = true;
        setFileId(id);
        setPages(uploadedResult.pageCount);
        setEmptyPages(uploadedResult.emptyPages?.length ?? 0);
        sessionStorage.setItem(savedFileKey, id);
      }
      setStatus("已上传，等待 Agent 领取解析任务…");
      const task = await resumeApi.parse(id, ocrRequested);
      sessionStorage.setItem(savedResumeKey, task.resumeId);
      setResumeId(task.resumeId);
    } catch (cause) {
      setBusy(false);
      // 上传被服务端拒绝时 reject 带 code：服务端不返回实际页数，主句不带 N；体积用本地文件大小
      const code = (cause as { code?: string } | null)?.code ?? "";
      setErrorCode(code);
      const sizeMB = file ? `${(file.size / 1_048_576).toFixed(1)}MB` : undefined;
      setError(rejectTitle(code, undefined, sizeMB)
        ?? (cause instanceof Error ? cause.message : "上传或解析失败，请重试。"));
      // 只有校验码才把 check 置为 error（禁掉主按钮）；其余失败主按钮保持可重试
      if (!uploaded && VALIDATION_CODES.has(code)) setCheck({ status: "error", code });
    }
  };

  const cancel = async () => {
    if (!resumeId) return;
    await resumeApi.cancel(resumeId).catch(() => {});
    sequence.current++;
    setResumeId(null); setBusy(false); setStage(undefined); setProgress(undefined);
    setStatus("解析已取消，可重试。");
    sessionStorage.removeItem(savedResumeKey);
  };

  const parsing = Boolean(resumeId && stage);
  const activeStep = stage ? (STAGE_STEP[stage] ?? 1) : 1;
  // 校验失败态：选中的文件被预检 / 同步校验 / 服务端上传拒绝拦下（带校验码、没有 fileId），拖拽框转红框
  const validationFailed = Boolean(file && error && !fileId && !parsing && VALIDATION_CODES.has(errorCode));
  // 拖拽框可见：空态或校验失败态；解析中（含刷新恢复、没有本地文件的解析）不显示
  const dropZoneVisible = (!parsing && !file) || validationFailed;
  // 标题：空态 / 已选 / 校验失败为 01；解析中与解析失败为 02（描述按是否仍在进行区分）
  const heading = parsing || (error && fileId)
    ? { number: 2, title: "正在整理你的经历…", description: parsing
        ? "保持页面打开即可，整理完成后自动进入核对。通常需要 30–90 秒。"
        : "解析未完成，可在下方重试或换一份文件。" }
    : { number: 1, title: "从你的经历开始制作作品集", description: validationFailed
        ? "选中的文件未通过校验，修正后即可继续。"
        : file && check.status === "ok"
        ? "文件已通过校验，确认无误后开始解析。"
        : "上传 PDF 简历，核对整理结果后再补充作品说明、链接和图片。" };

  // 已用时：用真实时间每秒重算，不依赖轮询节奏
  useEffect(() => {
    if (!parsing) return;
    const started = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [parsing]);
  // 通知页面外壳（步骤条）当前是否处于解析中
  useEffect(() => { onParsingChange?.(parsing); }, [parsing, onParsingChange]);
  // 供应商名单来自 /api/config（服务端按 .env.agent 回显），不再写死；拿不到就保持无名单的通用句，不阻塞上传
  useEffect(() => {
    let alive = true;
    resumeApi.config().then(
      (config) => { if (alive) setProviders(config.textProviders); },
      () => { /* 接口不可用：披露行照常显示，只是不带名单 */ });
    return () => { alive = false; };
  }, []);

  // 首行：有文件时带体积；刷新恢复的解析没有文件信息，不伪造体积
  const sizePart = file ? `${(file.size / 1_048_576).toFixed(1)}MB · ` : "";
  const firstLine = `已上传 ${file?.name ?? "PDF"}（${sizePart}${pages ? `${pages} 页` : "页数未知"} · 未加密${emptyPages ? ` · 含 ${emptyPages} 页空白` : ""}）`;

  return <section className="proof-step-page home-upload" id="upload" aria-label="上传简历">
      <StepHeader {...heading} />
      <div className="proof-upload-layout">
        <div className="proof-upload-main">
          {/* 失败横幅放在拖拽框上方：主句 + 部分原因附带的解法句 */}
          {error && <div className="proof-error-banner" role="alert">
            <b className="proof-error-mark" aria-hidden="true">!</b>
            <div>
              <p><strong>{error}</strong></p>
              {errorCode && REJECT_HINTS[errorCode] && <p className="proof-microcopy">{REJECT_HINTS[errorCode]}</p>}
            </div>
          </div>}
          {/* input 常驻 DOM（拖拽框收起后「重新选择」仍要能打开它）；空态用 label 关联，点击框内按钮即选文件。
              透明遮罩下的 input 仍在 Tab 顺序里：拖拽框可见时保留键盘入口，chip 态下退出，避免多停一站 */}
          <input ref={inputRef} id="proof-upload-input" className="proof-upload-input" type="file" disabled={busy}
            tabIndex={dropZoneVisible ? 0 : -1}
            accept=".pdf,application/pdf" aria-label="选择或拖入 PDF 简历"
            onChange={(event) => choose(event.currentTarget.files?.[0])} />
          {/* 空态与校验失败态都渲染拖拽框：失败时转红框，只显示文件名 · 体积 · 页数，不再放选择按钮；
              刷新恢复的解析没有本地文件，但解析进行中不露框 */}
          {dropZoneVisible && <ProofCard className="proof-upload-card" data-dragging={dragging && !busy || undefined}
            data-error={validationFailed || undefined}
            onDragOver={(event) => event.preventDefault()}
            onDragEnter={(event) => { event.preventDefault(); dragDepth.current++; setDragging(true); }}
            onDragLeave={() => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } }}
            onDrop={(event) => { event.preventDefault(); dragDepth.current = 0; setDragging(false); choose(event.dataTransfer.files[0]); }}>
            <span className="proof-upload-arrow" aria-hidden="true">↑</span>
            {validationFailed && file
              ? <>
                <p className="proof-upload-title">{file.name} · {(file.size / 1_048_576).toFixed(1)}MB{pages ? ` · ${pages} 页` : ""}</p>
                {/* 校验失败：换文件是唯一出路，不给上传入口；超限类原因附压缩方法（内联展开，不外链）。
                    两个出口放在红框内（upload.html），不再占下方操作区 */}
                <div className="proof-upload-card-actions">
                  <ProofButton variant="primary" onClick={remove}>重新选择文件</ProofButton>
                  {(errorCode === "PDF_PAGE_LIMIT" || errorCode === "FILE_TOO_LARGE") && <details className="proof-hint">
                    <summary className="proof-button proof-button--quiet">了解如何压缩 PDF</summary>
                    <p className="proof-microcopy">导出时缩小图片或拆分文档可减少页数与体积。</p>
                  </details>}
                </div>
              </>
              : <>
                <p className="proof-upload-title">{dragging ? "松开鼠标，开始解析简历" : "将 PDF 拖到这里，或点击选择文件"}</p>
                <label className="proof-upload-trigger" htmlFor="proof-upload-input">
                  <span className="proof-upload-button" aria-hidden="true">选择 PDF 文件</span>
                </label>
                <p className="proof-microcopy">或按 Enter 选择文件</p>
              </>}
          </ProofCard>}
          {/* 解析进行中隐藏文件行与操作区，取消入口收进解析卡；校验失败态用红框代替文件行 */}
          {file && !parsing && !validationFailed && <div className="proof-file-chip">
            <span className="proof-file-thumb" aria-hidden="true" />
            <div>
              <strong>{file.name}</strong>
              <span className="proof-file-meta">{(file.size / 1_048_576).toFixed(1)}MB
                {check.status === "checking" ? <span> 正在检查文件…</span>
                  : check.status === "ok" ? <b className="ok"> ✓ 页数 {check.pageCount} / 20 · 未加密</b>
                  : check.status === "skipped" ? <span> 未能预检，上传后由服务端校验</span>
                  : null}</span>
            </div>
            <ProofButton variant="secondary" className="proof-button--sm" disabled={busy} onClick={() => inputRef.current?.click()}>重新选择</ProofButton>
            {/* upload.html .icon-btn：26px 方形图标按钮，名字由 aria-label 提供 */}
            <button type="button" className="proof-icon-button" disabled={busy} aria-label="移除文件" onClick={remove}>✕</button>
          </div>}
          {/* 上传前披露跟在拖拽框 / chip 之后（upload.html .privacy）：供应商在行内可见，「查看数据与保留说明」内联折叠细节；
              保留期限同时写在右侧规则卡。解析中已上传，不再显示 */}
          {!parsing && <div className="proof-privacy">
            <span aria-hidden="true">🔒</span> 整理所需文字将由配置的模型供应商处理{providers?.length ? `（${providers.join(" / ")}）` : ""}，
            <details>
              <summary>查看数据与保留说明</summary>
              <ul>
                <li>原件与草稿保留 30 天，可随时提前删除</li>
                <li>作品集会附上原简历 PDF，访客可直接下载；作品附件独立于私有原件的 30 天期限</li>
                <li>供应商只接收逐条格式化的必要文字</li>
                <li>照片只在主动提交后交给图像供应商</li>
                <li>到期自动删除</li>
              </ul>
            </details>
          </div>}
          {/* 解析进行中与校验失败态都不渲染操作区：前者取消入口在解析卡，后者出口在红框内 */}
          {!parsing && !validationFailed && <div className="proof-actions">
            {/* 选了新文件要等预检通过才能上传（预检本身没跑起来时放行，交给服务端）；刷新恢复的 fileId 没有本地文件，直接可重试 */}
            <ProofButton variant="primary" disabled={busy || (file ? check.status !== "ok" && check.status !== "skipped" : !fileId)} onClick={() => void start()}>
              {fileId ? "重新解析原 PDF" : "上传并解析简历 →"}</ProofButton>
            {fileId && ocrAvailable && !busy && <ProofButton onClick={() => void start(true)}>
              尝试本机 OCR</ProofButton>}
            {resumeId && <ProofButton onClick={() => void cancel()}>取消解析</ProofButton>}
            {file && !busy && <ProofButton onClick={remove}>再看看别的文件</ProofButton>}
            {/* 只在解析失败 / 超时后出现，进行中不常驻以免诱导取消已计费的任务 */}
            {fileId && !busy && error && <ProofButton onClick={resetFile}>换一份文件</ProofButton>}
          </div>}
          {parsing ? <div className="proof-parse-card" role="status">
            <ol className="proof-parse-steps">
              <li data-state="done"><span className="proof-step-dot" aria-hidden="true">✓</span>{firstLine}</li>
              {PARSE_STEPS.slice(1).map((label, index) => {
                // row 是该行在后三步中的序号，与 STAGE_STEP 的步骤号对齐
                const row = index + 1;
                const state = row < activeStep ? "done" : row === activeStep ? "active" : "";
                return <li key={label} data-state={state || undefined}>
                  <span className="proof-step-dot" aria-hidden="true">{state === "done" ? "✓" : state === "active" ? "◌" : row + 1}</span>
                  {label}{state === "active" ? "…" : ""}
                </li>;
              })}
            </ol>
            <p className="proof-parse-pct">约 {progress ?? 0}% · 已用时 {elapsed} 秒</p>
            <div className="proof-progress-track" aria-hidden="true">
              <div className="proof-progress-fill" style={{ width: `${progress ?? 0}%` }} />
            </div>
            {resumeId && <ProofButton onClick={() => void cancel()}>取消解析</ProofButton>}
          </div> : status ? <p role="status">{status}</p> : null}
          {doneResumeId && <div className="proof-file-ready" role="status">
            <div>
              <strong>上次解析已完成</strong>
              <span>可继续核对这份草稿，或选择新 PDF 重新上传</span>
            </div>
            <a className="proof-button proof-button--primary" href={`/editor/${encodeURIComponent(doneResumeId)}`}>继续核对 · 打开编辑器 →</a>
          </div>}
        </div>
        <aside className="proof-upload-side">
          {parsing ? <div className="proof-parse-skeleton" aria-hidden="true">
            {Array.from({ length: 10 }, (_, index) => <div key={index} className="proof-skeleton-card">
              <span className="ln" style={{ width: "32%" }} /><span className="ln" /><span className="ln" style={{ width: "74%" }} />
            </div>)}
          </div> : validationFailed
            ? <ProofCard as="section" className="proof-upload-rules" aria-label="常见校验失败">
              <h3>常见校验失败</h3>
              <dl>
                <dt>加密</dt>
                <dd>请先解除 PDF 密码保护再上传</dd>
                <dt>超限</dt>
                <dd>{"文件 > 10MB 或页数 > 20 页"}</dd>
                <dt>扫描版</dt>
                <dd>无文本层：普通解析失败后会提示尝试本机 OCR</dd>
              </dl>
            </ProofCard>
            : file
            ? <ProofCard as="section" className="proof-upload-rules" aria-label="解析会做什么">
              <h3>解析会做什么</h3>
              <ol>
                {/* 序号只是装饰（upload.html .tip-list .k），读屏按列表语义朗读 */}
                <li><span className="proof-rule-key" aria-hidden="true">1</span>提取 PDF 文本，按模块整理（经历 / 项目 / 技能…）</li>
                <li><span className="proof-rule-key" aria-hidden="true">2</span>逐条对照 PDF 原文核验内容</li>
                <li><span className="proof-rule-key" aria-hidden="true">3</span>显示的模块内全部条目进入作品集，低置信度条目需核对</li>
              </ol>
            </ProofCard>
            : <ProofCard as="section" className="proof-upload-rules" aria-label="上传规则">
              <h3>上传规则</h3>
              <ul>
                <li><span className="proof-rule-key" aria-hidden="true">✓</span>仅 PDF · 单次 1 个文件</li>
                <li><span className="proof-rule-key" aria-hidden="true">✓</span>大小 ≤ 10MB · 页数 1–20 页</li>
                <li><span className="proof-rule-key" aria-hidden="true">✓</span>不支持加密文件，选中后即时提示</li>
                <li><span className="proof-rule-key" aria-hidden="true">✓</span>扫描版 PDF 解析失败后可尝试本机 OCR</li>
                <li><span className="proof-rule-key" aria-hidden="true">✓</span>原件与草稿保留 30 天，可随时提前删除</li>
              </ul>
            </ProofCard>}
        </aside>
      </div>
  </section>;
}
