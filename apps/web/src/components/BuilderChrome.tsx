"use client";

import { useEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { paymentApi, type OwnedProject } from "../lib/paymentApi";
import "./workflow-ui.css";

export type WorkflowPhase = "landing" | "upload" | "confirm" | "quiz" | "result" | "delivery" | "mock";

const progressSteps = ["上传简历", "解析与补充", "挑选风格", "生成网站"] as const;
const phaseStep: Record<Exclude<WorkflowPhase, "landing" | "mock">, number> = {
  upload: 1,
  confirm: 2,
  quiz: 3,
  result: 4,
  delivery: 4
};

export type WorkflowStepTarget = { href?: string; onClick?: () => void };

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

export function WorkflowProgress({ phase, targets = {} }: {
  phase: WorkflowPhase;
  targets?: Partial<Record<number, WorkflowStepTarget>>;
}) {
  const active = phase === "landing" || phase === "mock" ? 0 : phaseStep[phase];
  return <nav className="proof-progress" aria-label="生成进度">
    <ol>
      {progressSteps.map((label, index) => {
        const step = index + 1;
        const target = targets[step];
        const content = <><span className="workflow-step-number" aria-hidden="true">{step}</span> {label}</>;
        return <li key={label} className={step === active ? "is-active" : step < active ? "is-done" : ""} aria-current={step === active ? "step" : undefined}>
          {target?.href ? <a href={target.href}>{content}</a>
            : target?.onClick ? <button type="button" onClick={target.onClick}>{content}</button>
            : <span className="proof-progress-unavailable" aria-disabled="true" title="完成前面步骤后可进入">{content}</span>}
        </li>;
      })}
    </ol>
  </nav>;
}

export function StepHeader({ number, title, description }: { number: number; title: string; description: string }) {
  return <header className="proof-step-heading">
    <p>制作流程 / {String(number).padStart(2, "0")}</p>
    <h1>{title}</h1>
    <span>{description}</span>
  </header>;
}

export function ProjectRecoveryId({ projectId }: { projectId: string }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void paymentApi.showRecoveryId(projectId).then(({ recoveryId }) => {
      if (active) setValue(recoveryId);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : "暂时无法获取恢复 ID。");
    });
    return () => { active = false; };
  }, [projectId, attempt]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      field.current?.focus();
      field.current?.select();
    }
  };

  return <section className="proof-project-recovery">
    <p>请妥善保存项目恢复 ID。清除网站 Cookie 或更换浏览器后，可用它恢复作品草稿和购买资格。持有该 ID 的人可以接管项目。</p>
    {value ? <>
      <label className="proof-field"><span>项目恢复 ID</span>
        <input ref={field} readOnly value={value} onFocus={(event) => event.currentTarget.select()} />
      </label>
      <ProofButton variant="quiet" onClick={() => void copy()}>{copied ? "已复制" : "复制项目恢复 ID"}</ProofButton>
    </> : error ? <>
      <p className="proof-inline-error" role="alert">{error}</p>
      <ProofButton onClick={() => { setError(""); setAttempt(attempt + 1); }}>重新获取</ProofButton>
    </> : <p role="status">正在获取项目恢复 ID…</p>}
  </section>;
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

export function WorkflowChrome({ children, navigation, action, progress, onHome, onStart }: {
  children: ReactNode;
  navigation?: ReactNode;
  action: ReactNode;
  progress?: ReactNode;
  onHome?: () => void;
  onStart?: () => void;
}) {
  const brand = (width: number, height: number, className?: string) => {
    const logo = <img src="/logo.png" alt="BuildURProfile" width={width} height={height} />;
    const label = "返回 BuildURProfile 首页";
    return onHome
      ? <button type="button" className={className} onClick={onHome} aria-label={label}>{logo}</button>
      : <a className={className} href="/" aria-label={label}>{logo}</a>;
  };

  return <div className="proof-page workflow-ui">
    <header className={navigation ? "proof-nav workflow-nav" : "proof-nav workflow-nav workflow-nav--compact"}>
      {brand(104, 54, "proof-brand")}
      {navigation}
      <div className="workflow-nav-action">{action}</div>
    </header>
    {progress}
    <main className="proof-main">{children}</main>
    <footer className="proof-footer workflow-footer">
      {brand(88, 46, "workflow-footer-brand")}
      <a href="/upload" onClick={onStart ? event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onStart();
      } : undefined}>开始制作</a>
    </footer>
  </div>;
}

export function BuilderChrome({ children, projectCount, showNavigation = true, onHome, onStart, onProjects, onSample, onSection }: {
  children: ReactNode;
  projectCount: number;
  showNavigation?: boolean;
  onHome: () => void;
  onStart?: () => void;
  onProjects: () => void;
  onSample: () => void;
  onSection: (section: "about" | "process") => void;
}) {
  return <WorkflowChrome onHome={onHome} onStart={onStart}
    navigation={showNavigation && <nav aria-label="主导航">
      <button type="button" onClick={() => onSection("about")}>产品介绍</button>
      <button type="button" onClick={onSample}>作品集样例</button>
      <button type="button" onClick={() => onSection("process")}>制作流程</button>
    </nav>}
    action={<ProofButton onClick={onProjects} aria-label={`我的项目，共 ${projectCount} 个`}>我的项目</ProofButton>}>
    {children}
  </WorkflowChrome>;
}
