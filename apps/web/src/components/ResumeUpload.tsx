"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { RESUME_MAX_PAGES } from "../../../../packages/contracts/src/resume-input.mjs";
import { resumeApi } from "../lib/resumeApi";
import { preflightPdf } from "../lib/pdfPreflight";
import { ProofButton, ProofCard, StepHeader } from "./BuilderChrome";

const savedResumeKey = "burp-agent-resume-id";
const savedFileKey = "burp-agent-file-id";
const sampleResumeUrl = "/sample/resume-example.pdf";
const sampleResumeName = "示例简历.pdf";

// 解析阶段 → 四步列表里「正在进行」的步骤号（首行「已上传」恒为完成）
const STAGE_STEP: Record<string, 1 | 2 | 3> = {
  queued: 1, validate_source: 1, prepare_pages: 1, parse_resume: 2, extract_layout: 1, extract_dual: 1, ocr_pages: 1,
  fuse_fields: 2, classify_sections: 2, map_design_modules: 2, split_items: 2, format_items: 2,
  verify_evidence: 3, complete_draft: 3
};
// 第 4 步对应 Agent 的 verify_evidence / complete_draft：解析页已不逐条显示原文摘录，这里只说「核对原文依据」
const PARSE_STEPS = ["准备页面图像和文本", "按模块整理", "核对原文依据"] as const;
const ACTIVE_STAGE_LABEL: Record<string, string> = {
  queued: "等待解析", validate_source: "检查 PDF", prepare_pages: "准备页面图像和文本",
  parse_resume: "AI 正在解析并整理简历", verify_evidence: "核对原文依据", extract_layout: "提取文本", extract_dual: "并行提取页面图像和文字", ocr_pages: "识别扫描页文字",
  fuse_fields: "合并并核对提取结果", classify_sections: "识别简历模块和条目", format_items: "AI 正在整理条目", complete_draft: "保存草稿"
};

// 服务端错误码 → 用户可读文案（与后端 files.mjs 的上传校验一一对应）；
// 页数 / 体积两条由 rejectTitle 带上实际值，这里的旧句只作兜底
const REJECT_COPY: Record<string, string> = {
  FILE_TOO_LARGE: "文件超过 10MB。",
  PDF_PAGE_LIMIT: `页数超出限制（> ${RESUME_MAX_PAGES} 页）。`,
  PDF_ENCRYPTED: "不支持加密 PDF，请解除密码后重新上传。",
  PDF_NO_TEXT: "这份 PDF 没有可辨认的文字，请检查页面清晰度后重试。",
  OCR_UNAVAILABLE: "本机 OCR 服务未安装，请联系管理员。",
  OCR_LANGUAGE_MISSING: "本机 OCR 缺少中文或英文语言包，请联系管理员。",
  OCR_TIMEOUT: "本机 OCR 处理超时，可重试。",
  PARSE_WORKFLOW_RETIRED: "解析流程已更新，请重新解析这份 PDF。",
  PARSE_REQUEST_TOO_LARGE: "图像和文本超出解析容量，请压缩 PDF 或减少页数。",
  PARSE_TIMEOUT: "简历解析超时，可重试。",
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
    return pageCount ? `页数超出限制（${pageCount} 页 > ${RESUME_MAX_PAGES} 页）。` : REJECT_COPY.PDF_PAGE_LIMIT;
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

export function ResumeUpload({ renderLayout }: {
  renderLayout?: (content: ReactNode, parsing: boolean, cancel: () => void) => ReactNode;
} = {}) {
  const [file, setFile] = useState<File | null>(null);
  const [fileId, setFileId] = useState<string | null>(null);
  const [resumeId, setResumeId] = useState<string | null>(null);
  const [sessionRestored, setSessionRestored] = useState(false);
  const [pages, setPages] = useState<number | null>(null);
  const [emptyPages, setEmptyPages] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [stage, setStage] = useState<string | undefined>();
  const [progress, setProgress] = useState<number | undefined>();
  // 解析已用时（秒）：从首次拿到 stage 起算
  const [elapsed, setElapsed] = useState(0);
  const [parseDelayed, setParseDelayed] = useState(false);
  const [error, setError] = useState("");
  // 记录最近一次失败的 errorCode，用于附带操作提示
  const [errorCode, setErrorCode] = useState("");
  const [doneResumeId, setDoneResumeId] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>({ status: "idle" });
  const [sampleLoading, setSampleLoading] = useState(false);
  const [sampleError, setSampleError] = useState("");
  const [sampleSelected, setSampleSelected] = useState(false);
  const sampleRequest = useRef<AbortController | null>(null);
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

  useEffect(() => () => {
    sampleRequest.current?.abort();
    sampleRequest.current = null;
  }, []);

  useEffect(() => {
    const id = sessionStorage.getItem(savedResumeKey);
    const storedFileId = sessionStorage.getItem(savedFileKey);
    if (storedFileId) setFileId(storedFileId);
    if (id) setResumeId(id);
    setSessionRestored(true);
  }, []);

  useEffect(() => {
    if (!resumeId) return;
    const current = ++sequence.current;
    let timer: ReturnType<typeof setTimeout>;
    setParseDelayed(false);
    // 90 秒只切换等待文案。任务是否超时由服务端决定，客户端继续轮询同一任务。
    const delayNoticeAt = Date.now() + 90_000;
    const poll = async () => {
      try {
        const next = await resumeApi.status(resumeId);
        if (current !== sequence.current) return;
        if (next.fileId) {
          setFileId(next.fileId);
          sessionStorage.setItem(savedFileKey, next.fileId);
        }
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
        if (Date.now() >= delayNoticeAt) setParseDelayed(true);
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

  const cancelSampleLoad = () => {
    sampleRequest.current?.abort();
    sampleRequest.current = null;
    setSampleLoading(false);
    setSampleError("");
  };

  // 回到空态：取消未完成的任务、清掉持久化 ID 与所有解析状态；同时作废在途预检，
  // 否则先选的文件晚到的预检结果会写进新文件的红框（同步校验分支不经过 preflightSeq）
  const resetFile = () => {
    cancelSampleLoad();
    setSampleSelected(false);
    if (resumeId) void resumeApi.cancel(resumeId).catch(() => {});
    sequence.current++;
    preflightSeq.current++;
    sessionStarted.current = false;
    sessionStorage.removeItem(savedResumeKey);
    sessionStorage.removeItem(savedFileKey);
    setFile(null); setFileId(null); setResumeId(null); setPages(null); setEmptyPages(0); setDoneResumeId(null);
    setStatus(""); setStage(undefined); setProgress(undefined); setError(""); setErrorCode("");
    setParseDelayed(false);
    setCheck({ status: "idle" });
  };

  const choose = (next: File | undefined, source: "upload" | "sample" = "upload") => {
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
    setSampleSelected(source === "sample");
    // 前端预检：选中瞬间取页数与加密状态，不等上传；seq 守卫丢弃过期结果
    const seq = ++preflightSeq.current;
    setCheck({ status: "checking" });
    void preflightPdf(next).then(({ pageCount }) => {
      if (seq !== preflightSeq.current) return;
      if (pageCount > RESUME_MAX_PAGES) {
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

  const chooseSample = async () => {
    if (busy || sampleRequest.current) return;
    const controller = new AbortController();
    sampleRequest.current = controller;
    setSampleLoading(true);
    setSampleError("");
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(sampleResumeUrl, { signal: controller.signal, credentials: "same-origin" });
      if (!response.ok) throw new Error("SAMPLE_UNAVAILABLE");
      const bytes = await response.arrayBuffer();
      // 改选个人文件或离开页面后，晚到的响应不能覆盖当前选择。
      if (sampleRequest.current !== controller) return;
      if (controller.signal.aborted || new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") {
        throw new Error("SAMPLE_UNAVAILABLE");
      }
      choose(new File([bytes], sampleResumeName, { type: "application/pdf" }), "sample");
    } catch {
      if (sampleRequest.current === controller) {
        setSampleError("示例简历暂时无法载入，请重试，或选择自己的 PDF。");
      }
    } finally {
      clearTimeout(timeout);
      if (sampleRequest.current === controller) {
        sampleRequest.current = null;
        setSampleLoading(false);
      }
    }
  };

  // 移除文件回到空态：同时作废在途预检，避免它晚到后把 check 又写回去
  const remove = () => {
    if (busy) return;
    cancelSampleLoad();
    setSampleSelected(false);
    preflightSeq.current++;
    setFile(null); setPages(null); setCheck({ status: "idle" });
    setError(""); setErrorCode("");
  };

  const start = async () => {
    if (busy || (!file && !fileId)) return;
    if (resumeId) setResumeId(null);
    sessionStarted.current = true;
    setBusy(true); setError(""); setErrorCode("");
    setParseDelayed(false);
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
      const task = await resumeApi.parse(id, false);
      sessionStorage.setItem(savedResumeKey, task.resumeId);
      setResumeId(task.resumeId);
    } catch (cause) {
      setBusy(false);
      // 上传被服务端拒绝时 reject 带 code：服务端不返回实际页数，主句不带 N；体积用本地文件大小
      const code = (cause as { code?: string } | null)?.code ?? "";
      setErrorCode(code);
      const sizeMB = file ? `${(file.size / 1_048_576).toFixed(1)}MB` : undefined;
      setError(rejectTitle(code, pages && pages > RESUME_MAX_PAGES ? pages : undefined, sizeMB)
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
  // 等待当前标签页的记录恢复，避免首屏短暂把旧任务当成空白上传。
  const sampleVisible = sessionRestored && !file && !busy && (!resumeId || Boolean(doneResumeId)) && (!fileId || Boolean(doneResumeId));
  // 描述按是否仍在解析区分
  const heading = parsing || (error && fileId)
    ? { title: "正在整理你的经历…", description: parsing
        ? parseDelayed ? "整理时间比平时稍长，仍在处理中。完成后会自动进入核对，可随时取消。"
          : "保持页面打开即可，整理完成后自动进入核对。"
        : "解析未完成，可在下方重试或换一份文件。" }
    : { title: "从你的经历开始制作作品集", description: validationFailed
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

  // 首行：有文件时带体积；刷新恢复的解析没有文件信息，不伪造体积
  const sizePart = file ? `${(file.size / 1_048_576).toFixed(1)}MB · ` : "";
  const firstLine = `已上传 ${file?.name ?? "PDF"}（${sizePart}${pages ? `${pages} 页` : "页数未知"} · 未加密${emptyPages ? ` · 含 ${emptyPages} 页无文本层` : ""}）`;

  const content = <section className="proof-step-page home-upload" id="upload" aria-label="上传简历">
      <StepHeader {...heading} />
      {sampleVisible && <ProofCard as="section" className="proof-sample-resume" aria-labelledby="proof-sample-title" aria-busy={sampleLoading}>
        <div className="proof-sample-copy">
          <span className="proof-file-thumb" aria-hidden="true" />
          <div>
            <h2 id="proof-sample-title">没有准备简历？先快速体验</h2>
            <p>用一份完整的示例简历，体验从 PDF 到作品集的制作过程。</p>
          </div>
        </div>
        <div className="proof-sample-actions">
          <ProofButton variant="primary" disabled={sampleLoading} onClick={() => void chooseSample()}>
            {sampleLoading ? "正在载入示例…" : "使用示例简历 →"}
          </ProofButton>
          <a className="proof-button proof-button--quiet" href={sampleResumeUrl} target="_blank" rel="noopener noreferrer">预览 PDF ↗</a>
        </div>
        {sampleError && <p className="proof-sample-error" role="alert">{sampleError}</p>}
      </ProofCard>}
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
              {sampleSelected && <span className="proof-file-meta">示例简历</span>}
              <span className="proof-file-meta">{(file.size / 1_048_576).toFixed(1)}MB
                {check.status === "checking" ? <span> 正在检查文件…</span>
                  : check.status === "ok" ? <b className="ok"> ✓ 页数 {check.pageCount} / {RESUME_MAX_PAGES} · 未加密</b>
                  : check.status === "skipped" ? <span> 未能预检，上传后由服务端校验</span>
                  : null}</span>
            </div>
            <ProofButton variant="secondary" className="proof-button--sm" disabled={busy} onClick={() => inputRef.current?.click()}>重新选择</ProofButton>
            {/* upload.html .icon-btn：26px 方形图标按钮，名字由 aria-label 提供 */}
            <button type="button" className="proof-icon-button" disabled={busy} aria-label="移除文件" onClick={remove}>✕</button>
          </div>}
          {/* 解析进行中与校验失败态都不渲染操作区：前者取消入口在解析卡，后者出口在红框内 */}
          {!parsing && !validationFailed && <div className="proof-actions">
            {/* 选了新文件要等预检通过才能上传（预检本身没跑起来时放行，交给服务端）；刷新恢复的 fileId 没有本地文件，直接可重试 */}
            <ProofButton variant="primary" disabled={busy || (file ? check.status !== "ok" && check.status !== "skipped" : !fileId)} onClick={() => void start()}>
              {fileId ? "重新解析原 PDF" : "上传并解析简历 →"}</ProofButton>
            {resumeId && <ProofButton onClick={() => void cancel()}>取消解析</ProofButton>}
            {file && !busy && <ProofButton onClick={remove}>再看看别的文件</ProofButton>}
            {/* 只在解析失败 / 超时后出现，进行中不常驻以免诱导取消已计费的任务 */}
            {fileId && !busy && error && <ProofButton onClick={resetFile}>换一份文件</ProofButton>}
          </div>}
          {parsing ? <div className="proof-parse-card" role="status">
            <ol className="proof-parse-steps">
              <li data-state="done"><span className="proof-step-dot" aria-hidden="true">✓</span>{firstLine}</li>
              {PARSE_STEPS.map((label, index) => {
                // row 是该行在后三步中的序号，与 STAGE_STEP 的步骤号对齐
                const row = index + 1;
                const state = row < activeStep ? "done" : row === activeStep ? "active" : "";
                return <li key={label} data-state={state || undefined}>
                  <span className="proof-step-dot" aria-hidden="true">{state === "done" ? "✓" : state === "active" ? "◌" : row + 1}</span>
                  {state === "active" ? `${ACTIVE_STAGE_LABEL[stage ?? ""] ?? label}…` : state === "done" ? `${label}完成` : label}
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
                <dd>{`文件 > 10MB 或页数 > ${RESUME_MAX_PAGES} 页`}</dd>
                <dt>扫描版</dt>
                <dd>扫描版 PDF 会直接尝试读取页面图像，请确保文字清晰。</dd>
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
            : null}
          {!parsing && <ProofCard as="section" className="proof-upload-rules" aria-labelledby="proof-upload-notice">
            <h3 id="proof-upload-notice">{file ? "数据与保留说明" : "上传须知"}</h3>
            <ul>
              {!file && <>
                <li><span className="proof-rule-key" aria-hidden="true">✓</span>仅 PDF · 单次 1 个文件</li>
                <li><span className="proof-rule-key" aria-hidden="true">✓</span>大小 ≤ 10MB · 页数 1–{RESUME_MAX_PAGES} 页</li>
                <li><span className="proof-rule-key" aria-hidden="true">✓</span>不支持加密文件，选中后即时提示</li>
              </>}
              <li><span className="proof-rule-key" aria-hidden="true">✓</span>整页图像及必要文字会发送给外部解析服务，用于提取和核对简历内容。</li>
              <li><span className="proof-rule-key" aria-hidden="true">✓</span>私有原件与草稿保留 30 天，到期自动删除。</li>
              <li><span className="proof-rule-key" aria-hidden="true">✓</span>作品集会附上已上传的原简历，分享前请确认简历中的个人信息适合公开。</li>
            </ul>
          </ProofCard>}
        </aside>
      </div>
  </section>;
  return renderLayout ? renderLayout(content, parsing, () => void cancel()) : content;
}
