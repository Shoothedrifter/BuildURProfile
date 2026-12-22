"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DesignConfig } from "../../../packages/contracts/src/config";
import type { ResumeDraftV2 } from "../../../packages/contracts/src/resume-draft";
import { withConfirmedResume } from "../../../packages/contracts/src/resume-draft";
import type { GitHubDeployment, OwnedProject } from "./lib/paymentApi";
import { GitHubPagesDialog } from "./components/GitHubPagesDialog";
import { githubPagesApi, paymentApi } from "./lib/paymentApi";
import { resumeApi } from "./lib/resumeApi";
import { normalizeEditorLinks } from "./lib/resumeEdit";
import { useRouter, useSearchParams } from "next/navigation";
import { ReleaseView } from "./components/ReleaseView";
import { ProofButton } from "./components/BuilderChrome";
import { routes } from "./lib/routes";
import { isRenderableConfig, isUnavailableResume, persistProject, resumeResultError } from "./projectPersistence";
import { pendingEdits, useProjectList, useTouchInput } from "./useProjectList";
import { useProjectDelivery } from "./useProjectDelivery";

type ResultResume =
  | { key: string; status: "ready"; draft: ResumeDraftV2; saved: ResumeDraftV2 }
  | { key: string; status: "unavailable" }
  | { key: string; status: "failed"; message: string };

export default function ReleaseExperience({ projectId }: { projectId: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const publishing = search.get("panel") === "publish";
  const deploymentId = search.get("github_deployment");
  const { projects, setProjects, offer, setOffer, deleteProject } = useProjectList();
  const isTouch = useTouchInput();
  const loadVersion = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [leaveTo, setLeaveTo] = useState("");
  const [recover, setRecover] = useState(false);
  const checkedEdits = useRef(false);
  const [savedConfig, setSavedConfig] = useState<DesignConfig | null>(null);
  const [error, setError] = useState("");
  const [generated, setGenerated] = useState<DesignConfig | null>(null);
  const [resultResumeId, setResultResumeId] = useState<string | null>(null);
  const [resultResume, setResultResume] = useState<ResultResume | null>(null);
  const [resumeReadAttempt, setResumeReadAttempt] = useState(0);
  const [legacyContentEdited, setLegacyContentEdited] = useState(false);
  const [projectRevision, setProjectRevision] = useState<number | null>(null);
  const [projectPaid, setProjectPaid] = useState(false);
  const [resultError, setResultError] = useState("");
  const [exporting, setExporting] = useState(false);
  const savingProject = useRef(false);
  const allowResultLeave = useRef(false);
  const [githubDialog, setGitHubDialog] = useState<{ paymentReturn: boolean; deployment: GitHubDeployment | null } | null>(null);

  const { restoreDelivery, setRestoredDelivery, panel } = useProjectDelivery({
    projectId, offer, setOffer, setProjectPaid, saveProject, exporting, setExporting, setResultError
  });
  useEffect(() => {
    const version = ++loadVersion.current;
    setError("");
    void paymentApi.project(projectId).then(project => {
      if (loadVersion.current !== version) return;
      if (project.id !== projectId || !isRenderableConfig(project.config)) throw new Error("该项目的作品配置不完整，无法继续编辑。");
      setProjectRevision(project.revision);
      setProjectPaid(project.paid);
      setGenerated(project.config);
      setSavedConfig(project.resumeId ? null : project.config);
      setResultResumeId(project.resumeId ?? null);
      if (restoreDelivery(project)) setGitHubDialog({ paymentReturn: true, deployment: null });
    }).catch(cause => {
      if (version !== loadVersion.current) return;
      if (isUnavailableResume(cause)) pendingEdits.delete(projectId);
      setError(isUnavailableResume(cause) ? "项目不存在或当前会话无法访问。" : resumeResultError(cause));
    });
    return () => { loadVersion.current++; };
  }, [projectId, attempt]);

  useEffect(() => {
    if (!deploymentId) return;
    let active = true;
    void githubPagesApi.status(deploymentId).then(deployment => {
      if (!active) return;
      if (deployment.projectId !== projectId) throw new Error("部署记录与当前项目不匹配。");
      setGitHubDialog({ paymentReturn: false, deployment });
    }).catch(cause => { if (active) setResultError(resumeResultError(cause)); });
    return () => { active = false; };
  }, [projectId, deploymentId]);

  useEffect(() => {
    if (!publishing) setRestoredDelivery(false);
  }, [publishing]);

  const resultResumeKey = resultResumeId ? `${projectId ?? ""}:${resultResumeId}` : null;
  const resumeState = resultResumeKey && resultResume?.key === resultResumeKey ? resultResume : null;
  const sharedDraft = resumeState?.status === "ready" ? resumeState.draft : null;
  const linkedResume = resumeState?.status === "unavailable" ? null : resultResumeId;
  const pendingResume = Boolean(linkedResume && !resumeState);
  const draftDirty = Boolean(resumeState?.status === "ready" && resumeState.draft !== resumeState.saved);

  useEffect(() => {
    if (!resultResumeId || !resultResumeKey) return;
    let active = true;
    void resumeApi.read(resultResumeId).then(({ draft: stored }) => {
      if (active) setResultResume({ key: resultResumeKey, status: "ready", draft: stored, saved: stored });
    }).catch((cause: unknown) => {
      if (!active) return;
      setResultResume(isUnavailableResume(cause) ? { key: resultResumeKey, status: "unavailable" }
        : { key: resultResumeKey, status: "failed", message: resumeResultError(cause) });
    });
    return () => { active = false; };
  }, [resultResumeId, resultResumeKey, resumeReadAttempt]);

  useEffect(() => {
    if (!draftDirty && !legacyContentEdited) return;
    const warn = (event: BeforeUnloadEvent) => { if (!allowResultLeave.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draftDirty, legacyContentEdited]);

  const resultProjection = useMemo(() => {
    if (!sharedDraft || !generated) return null;
    try { return { config: withConfirmedResume(generated, normalizeEditorLinks(sharedDraft)), error: "" }; }
    catch (cause) { return { config: null, error: resumeResultError(cause) }; }
  }, [generated, sharedDraft]);
  const previewConfig = linkedResume ? resultProjection?.config ?? null : generated;
  const previewProblem = pendingResume ? "正在读取简历草稿…"
    : resumeState?.status === "failed" ? resumeState.message : resultProjection?.error ?? "";

  const dirty = draftDirty || legacyContentEdited;
  useEffect(() => {
    if (!generated || projectRevision == null || pendingResume || resumeState?.status === "failed") return;
    if (dirty) {
      pendingEdits.set(projectId, { revision: projectRevision, draft: sharedDraft, config: generated });
    } else if (!checkedEdits.current) {
      checkedEdits.current = true;
      const cached = pendingEdits.get(projectId);
      if (!cached) return;
      if (cached.revision === projectRevision && cached.draft?.resumeId === sharedDraft?.resumeId &&
          cached.draft?.revision === sharedDraft?.revision) setRecover(true);
      else setResultError("项目或简历版本已更新，未自动恢复之前的临时修改。");
    }
  }, [dirty, generated, pendingResume, projectId, projectRevision, resumeState, sharedDraft]);

  function navigate(url: string) {
    if (exporting || savingProject.current) return;
    if (dirty) setLeaveTo(url);
    else router.push(url);
  }

  const editGenerated = (update: (current: DesignConfig) => DesignConfig) => {
    setGenerated((previous) => previous ? update(previous) : previous);
    setLegacyContentEdited(true);
    setResultError("");
  };

  const editResultDraft = (update: (current: ResumeDraftV2) => ResumeDraftV2) => {
    setResultResume(previous => previous?.status === "ready" && previous.key === resultResumeKey
      ? { ...previous, draft: update(previous.draft) } : previous);
    setResultError("");
  };

  async function saveProject(): Promise<OwnedProject> {
    if (!generated || !previewConfig) throw new Error(previewProblem || "请先生成作品。");
    if (savingProject.current) throw new Error("正在保存，请稍候。");
    if (projectRevision == null) throw new Error("请重新打开项目后再保存。");
    const version = loadVersion.current;
    savingProject.current = true;
    try {
      const project = await persistProject(previewConfig, projectId, projectRevision, sharedDraft, draftDirty);
      if (version !== loadVersion.current) throw new Error("已离开当前项目。");
      pendingEdits.delete(projectId);
      if (project.draft && resultResumeKey) {
        setResultResume({ key: resultResumeKey, status: "ready", draft: project.draft, saved: project.draft });
      }
      setProjectRevision(project.revision);
      setProjectPaid(project.paid);
      setResultResumeId(project.resumeId ?? null);
      setGenerated(project.config);
      setSavedConfig(project.config);
      setLegacyContentEdited(false);
      void paymentApi.projects().then(setProjects).catch(() => {});
      return project;
    } finally { savingProject.current = false; }
  }

  const saveDraft = async () => {
    if (!generated || exporting || savingProject.current) return false;
    const version = loadVersion.current;
    setExporting(true);
    setResultError("");
    try {
      await saveProject();
      return version === loadVersion.current;
    } catch (cause) {
      if (version === loadVersion.current) setResultError(resumeResultError(cause));
      return false;
    } finally {
      setExporting(false);
    }
  };

  const returnToStyle = async () => {
    if (exporting || savingProject.current || (linkedResume && !sharedDraft)) return;
    if (dirty && !await saveDraft()) return;
    const templateId = generated && "templateId" in generated ? generated.templateId : null;
    router.push(linkedResume ? routes.style(linkedResume, typeof templateId === "string" ? templateId : undefined) : routes.upload);
  };

  if (!generated && !error) return <main className="proof-step-page" role="status">正在读取作品…</main>;
  return <>
    <ReleaseView publishing={publishing} error={error}
      retryProject={() => setAttempt(value => value + 1)}
      onHome={() => navigate(routes.home)}
      onUpload={() => navigate(routes.upload)}
      {...panel}
      resultResumeId={linkedResume}
      sharedDraft={sharedDraft}
      previewConfig={previewConfig}
      previewProblem={previewProblem}
      resumeUnavailable={resumeState?.status === "unavailable"}
      resultHasUnsavedChanges={dirty}
      previewLoading={pendingResume}
      retryReadResume={resumeState?.status === "failed" ? () => {
        setResultResume(null);
        setResumeReadAttempt(attempt => attempt + 1);
      } : undefined}
      generated={generated}
      projectId={projectId}
      projectPaid={projectPaid}
      isTouch={isTouch}
      projects={projects}
      offer={offer}
      draftSaved={Boolean(generated && generated === savedConfig && !draftDirty)}
      resultError={resultError}
      exporting={exporting}
      onEditResultDraft={editResultDraft}
      onEditGenerated={editGenerated}
      onSaveDraft={() => void saveDraft()}
      onGitHubPages={offer?.githubPagesEnabled ? () => setGitHubDialog({ paymentReturn: false, deployment: null }) : undefined}
      githubPagesDialog={githubDialog && generated && <GitHubPagesDialog
        projectId={projectId} paid={projectPaid} offer={offer} pixel={"templateId" in generated && generated.templateId === "pixel-world-v1"}
        paymentReturn={githubDialog.paymentReturn} initialDeployment={githubDialog.deployment}
        saveProject={saveProject} onPaid={() => setProjectPaid(true)} onClose={() => {
          if (deploymentId) {
            router.replace(routes.release(projectId), { scroll: false });
          }
          setGitHubDialog(null);
        }} />}
      onResumeProject={project => { if (project.id !== projectId) navigate(routes.release(project.id)); }}
      onDeleteProject={async project => {
        await deleteProject(project);
        if (project.id === projectId) router.replace(routes.home);
      }}
      onChangeTemplate={() => void returnToStyle()}
    />
    {(leaveTo || recover) && <div className="proof-dialog-backdrop">
      <section className="proof-dialog" role="dialog" aria-modal="true" aria-labelledby="release-leave">
        <h2 id="release-leave">{recover ? "发现未保存的临时修改" : "当前作品有未保存的修改"}</h2>
        <div className="proof-actions">
          {recover ? <ProofButton onClick={() => {
            const cached = pendingEdits.get(projectId);
            if (cached?.draft && resumeState?.status === "ready") setResultResume({ ...resumeState, draft: cached.draft });
            else if (cached) { setGenerated(cached.config); setLegacyContentEdited(true); }
            setRecover(false);
          }}>恢复修改</ProofButton> : <>
            <ProofButton disabled={exporting} onClick={async () => {
              if (await saveDraft()) router.push(leaveTo);
              setLeaveTo("");
            }}>保存并离开</ProofButton>
            <ProofButton disabled={exporting} onClick={() => setLeaveTo("")}>继续编辑</ProofButton>
          </>}
          <ProofButton disabled={exporting} onClick={() => {
            pendingEdits.delete(projectId);
            if (recover) setRecover(false);
            else { allowResultLeave.current = true; router.push(leaveTo); }
          }}>放弃修改</ProofButton>
        </div>
      </section>
    </div>}
  </>;
}
