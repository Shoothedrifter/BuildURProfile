"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { paymentApi, type OwnedProject } from "../lib/paymentApi";
import "./workflow-ui.css";

export type WorkflowPhase = "landing" | "upload" | "confirm" | "quiz" | "result";

const progressSteps = ["上传简历", "解析与补充", "挑选风格", "生成网站"] as const;
const phaseStep: Record<Exclude<WorkflowPhase, "landing">, number> = {
  upload: 1,
  confirm: 2,
  quiz: 3,
  result: 4
};

type ProofButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "quiet";
  ref?: Ref<HTMLButtonElement>;
};

export function ProofButton({ variant = "secondary", className = "", type = "button", ...props }: ProofButtonProps) {
  return <button type={type} className={`proof-button proof-button--${variant} ${className}`.trim()} {...props} />;
}

export function ProofCard({ children, className = "", as: Tag = "div", ...props }: {
  children: ReactNode;
  className?: string;
  as?: "div" | "section" | "article";
} & HTMLAttributes<HTMLElement>) {
  return <Tag className={`proof-card ${className}`.trim()} {...props}>{children}</Tag>;
}

export function WorkflowProgress({ phase }: { phase: WorkflowPhase }) {
  const active = phase === "landing" ? 0 : phaseStep[phase];
  return <nav className="proof-progress" aria-label="生成进度">
    <ol>
      {progressSteps.map((label, index) => {
        const step = index + 1;
        return <li key={label} className={step === active ? "is-active" : step < active ? "is-done" : ""}
          aria-current={step === active ? "step" : undefined}>
          <span className="workflow-step"><span className="workflow-step-number" aria-hidden="true">{step}</span> {label}</span>
        </li>;
      })}
    </ol>
  </nav>;
}

export function StepHeader({ title, description }: { title: string; description: string }) {
  return <header className="proof-step-heading">
    <h1>{title}</h1>
    <span>{description}</span>
  </header>;
}

function CopySolidIcon() {
  return <svg viewBox="0 0 448 512" width="15" height="15" fill="currentColor" aria-hidden="true">
    <path d="M208 0L332.1 0c12.7 0 24.9 5.1 33.9 14.1l67.9 67.9c9 9 14.1 21.2 14.1 33.9L448 336c0 26.5-21.5 48-48 48l-192 0c-26.5 0-48-21.5-48-48l0-288c0-26.5 21.5-48 48-48zM48 128l80 0 0 64-64 0 0 256 192 0 0-32 64 0 0 48c0 26.5-21.5 48-48 48L48 512c-26.5 0-48-21.5-48-48L0 176c0-26.5 21.5-48 48-48z" />
  </svg>;
}

function CopiedCheckIcon() {
  return <svg viewBox="0 0 448 512" width="15" height="15" fill="currentColor" aria-hidden="true">
    <path d="M438.6 105.4c12.5 12.5 12.5 32.8 0 45.3l-256 256c-12.5 12.5-32.8 12.5-45.3 0l-128-128c-12.5-12.5-12.5-32.8 0-45.3s32.8-12.5 45.3 0L160 338.7 393.4 105.4c12.5-12.5 32.8-12.5 45.3 0z" />
  </svg>;
}

export function CopyableInput({ value, label, copyLabel, onCopy }: {
  value: string;
  label: string;
  copyLabel: string;
  onCopy?: () => Promise<boolean> | boolean | void;
}) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  const markCopied = () => {
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setCopied(false);
    }, 2000);
  };

  const copy = async () => {
    if (onCopy) {
      const ok = await onCopy();
      if (ok !== false) markCopied();
      else {
        field.current?.focus();
        field.current?.select();
      }
      return;
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      markCopied();
    } catch {
      field.current?.focus();
      field.current?.select();
    }
  };

  return <div className="proof-copy-input">
    <input ref={field} readOnly aria-label={label} value={value} onFocus={(event) => event.currentTarget.select()} />
    <button type="button" className="proof-copy-icon-button" aria-label={copyLabel}
      title={copied ? "已复制" : copyLabel} data-copied={copied || undefined} onClick={() => void copy()}>
      {copied ? <CopiedCheckIcon /> : <CopySolidIcon />}
    </button>
    {copied && <span className="proof-copy-status" role="status">已复制</span>}
  </div>;
}

export function ProjectRecoveryId({ projectId }: { projectId: string }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void paymentApi.showRecoveryId(projectId).then(({ recoveryId }) => {
      if (active) setValue(recoveryId);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : "暂时无法获取恢复 ID。");
    });
    return () => { active = false; };
  }, [projectId, attempt]);

  return <ProofCard as="section" className="proof-project-recovery proof-delivery-card">
    <h3 className="proof-delivery-card-title">项目恢复ID</h3>
    <p>请妥善保存。清除网站 Cookie 或更换浏览器后，可用它恢复作品草稿和购买资格。持有该 ID 的人可以接管项目。</p>
    {value ? <CopyableInput label="项目恢复 ID" copyLabel="复制项目恢复 ID" value={value} /> : error ? <>
      <p className="proof-inline-error" role="alert">{error}</p>
      <ProofButton onClick={() => { setError(""); setAttempt(attempt + 1); }}>重新获取</ProofButton>
    </> : <p role="status">正在获取项目恢复 ID…</p>}
  </ProofCard>;
}

export function ProjectsDialog({ open, projects, onClose, onSelect, onDelete }: {
  open: boolean;
  projects: readonly OwnedProject[];
  onClose: () => void;
  onSelect: (project: OwnedProject) => void;
  onDelete: (project: OwnedProject) => Promise<void>;
}) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [visibleRecoveryId, setVisibleRecoveryId] = useState<string | null>(null);
  const [restoreInput, setRestoreInput] = useState("");
  const [restoreError, setRestoreError] = useState("");
  const [restoring, setRestoring] = useState(false);
  const close = () => {
    if (deletingId || restoring) return;
    setConfirmingId(null);
    setDeleteError("");
    setVisibleRecoveryId(null);
    setRestoreInput("");
    setRestoreError("");
    onClose();
  };
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deletingId, restoring, onClose, open]);

  const restore = async () => {
    setRestoring(true);
    setRestoreError("");
    try {
      const project = await paymentApi.restoreProject(restoreInput.trim());
      close();
      onSelect(project);
    } catch (cause) {
      setRestoreError(cause instanceof Error ? cause.message : "恢复项目失败，请重试。");
    } finally {
      setRestoring(false);
    }
  };

  const deleteSelected = async (project: OwnedProject) => {
    setDeletingId(project.id);
    setDeleteError("");
    try {
      await onDelete(project);
      setConfirmingId(null);
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : "删除项目失败，请重试。");
    } finally {
      setDeletingId(null);
    }
  };

  if (!open) return null;
  return <div className="proof-dialog-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) close();
  }}>
    <section className="proof-dialog" role="dialog" aria-modal="true" aria-labelledby="projects-dialog-title">
      <header>
        <div>
          <p>MY PROJECTS</p>
          <h2 id="projects-dialog-title">我的项目</h2>
        </div>
        <ProofButton variant="quiet" aria-label="关闭我的项目" onClick={close}>×</ProofButton>
      </header>
      {projects.length === 0 ? <p className="proof-dialog-empty">还没有保存的作品。完成生成后，项目会出现在这里。</p> : <ul className="proof-project-list">
        {projects.map((project) => {
          const name = project.config?.content?.profile?.name?.trim() || "未命名作品";
          return <li key={project.id}>
            <div>
              <strong>{name}</strong>
              <span>{project.paid ? "已解锁发布分享" : "未付款 · 可编辑和免费导出"}</span>
            </div>
            <div className="proof-project-actions">
              <ProofButton disabled={Boolean(deletingId) || restoring} onClick={() => { close(); onSelect(project); }}>继续编辑 →</ProofButton>
              {project.paid && <ProofButton variant="quiet" disabled={restoring} aria-expanded={visibleRecoveryId === project.id}
                onClick={() => setVisibleRecoveryId(visibleRecoveryId === project.id ? null : project.id)}>项目恢复 ID</ProofButton>}
              <ProofButton variant="quiet" disabled={Boolean(deletingId) || restoring} aria-label={`删除项目 ${name}`}
                onClick={() => { setConfirmingId(project.id); setDeleteError(""); }}>删除项目</ProofButton>
            </div>
            {visibleRecoveryId === project.id && <ProjectRecoveryId projectId={project.id} />}
            {confirmingId === project.id && <div className="proof-project-delete-confirm">
              <p>删除后无法恢复；已支付项目也无法继续分享或导出。分享链接和未使用的下载链接会失效，支付记录仍会保留。</p>
              <div>
                <ProofButton variant="primary" disabled={Boolean(deletingId)} onClick={() => void deleteSelected(project)}>
                  {deletingId === project.id ? "正在删除…" : "确认删除"}
                </ProofButton>
                <ProofButton variant="quiet" disabled={Boolean(deletingId)} onClick={() => { setConfirmingId(null); setDeleteError(""); }}>取消删除</ProofButton>
              </div>
              {deleteError && <p role="alert">{deleteError}</p>}
            </div>}
          </li>;
        })}
      </ul>}
      <form className="proof-project-recovery" onSubmit={(event) => { event.preventDefault(); if (!restoring) void restore(); }}>
        <label className="proof-field"><span>恢复已购项目</span>
          <input value={restoreInput} onChange={(event) => setRestoreInput(event.target.value)}
            placeholder="粘贴项目恢复 ID" maxLength={128} autoComplete="off" spellCheck={false} required disabled={restoring} />
        </label>
        <p>恢复后，项目将转移到当前浏览器。</p>
        {restoreError && <p className="proof-inline-error" role="alert">{restoreError}</p>}
        <ProofButton type="submit" disabled={restoring || Boolean(deletingId) || !restoreInput.trim()}>
          {restoring ? "正在恢复…" : "恢复项目"}
        </ProofButton>
      </form>
    </section>
  </div>;
}

export function WorkflowChrome({ children, phase, action, onHome, onUpload }: {
  children: ReactNode;
  phase: WorkflowPhase;
  action: ReactNode;
  onUpload?: () => void;
  onHome?: () => void;
}) {
  const brand = (width: number, height: number, className?: string) => {
    const logo = <img src="/logo.png" alt="BuildURProfile" width={width} height={height} />;
    const label = "返回 BuildURProfile 首页";
    return onHome
      ? <button type="button" className={className} onClick={onHome} aria-label={label}>{logo}</button>
      : <Link className={className} href="/" aria-label={label}>{logo}</Link>;
  };

  return <div className="proof-page workflow-ui">
    <header className="proof-nav workflow-nav">
      {brand(104, 54, "proof-brand")}
      <WorkflowProgress phase={phase} />
      <div className="workflow-nav-action">{action}</div>
    </header>
    <main className="proof-main">{children}</main>
    <footer className="proof-footer workflow-footer">
      {brand(88, 46, "workflow-footer-brand")}
      <Link href="/upload" onNavigate={onUpload ? event => { event.preventDefault(); onUpload(); } : undefined}>开始制作</Link>
    </footer>
  </div>;
}

export function BuilderChrome({ children, phase, back, projectCount, onHome, onProjects, onUpload }: {
  children: ReactNode;
  phase: "quiz" | "result";
  back?: ReactNode;
  projectCount: number;
  onHome: () => void;
  onUpload?: () => void;
  onProjects: () => void;
}) {
  return <WorkflowChrome phase={phase} onHome={onHome} onUpload={onUpload}
    action={<>{back}<ProofButton onClick={onProjects} aria-label={`我的项目，共 ${projectCount} 个`}>我的项目</ProofButton></>}>
    {children}
  </WorkflowChrome>;
}
