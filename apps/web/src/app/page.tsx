"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LaunchPage } from "../components/LaunchPage";
import { ProjectsDialog, ProofButton } from "../components/BuilderChrome";
import { useProjectList } from "../useProjectList";
import { routes } from "../lib/routes";
import { githubPagesApi } from "../lib/paymentApi";
import { generationApi } from "../lib/generationApi";
import { isRenderableConfig, persistProject, resumeResultError } from "../projectPersistence";

export default function HomePage() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [redirecting, setRedirecting] = useState(false);
  useEffect(() => {
    let active = true;
    function redirect() {
      const { hash, search } = window.location;
      if (hash.startsWith("#share=")) {
        setRedirecting(true);
        const token = /^#share=([A-Za-z0-9_-]{43})$/.exec(hash)?.[1];
        router.replace(routes.share(token ?? "invalid") + search);
        return;
      }
      const task = new URLSearchParams(search).get("github_deployment");
      if (!task) return;
      setRedirecting(true);
      void githubPagesApi.status(task).then(deployment => {
        if (active) router.replace(routes.deployment(deployment.projectId, task));
      }).catch(cause => { if (active) { setError(resumeResultError(cause)); setRedirecting(false); } });
    }
    redirect();
    window.addEventListener("hashchange", redirect);
    return () => { active = false; window.removeEventListener("hashchange", redirect); };
  }, [router]);
  return redirecting ? <main role="status">正在打开作品…</main> : <HomeExperience error={error} />;
}

function HomeExperience({ error }: { error: string }) {
  const router = useRouter();
  const { projects, offer, deleteProject } = useProjectList();
  const [open, setOpen] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(error);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    setLegacy(generationApi.canResumeGeneration());
    return () => { mounted.current = false; generationApi.stopPolling(); };
  }, []);
  async function resumeLegacy() {
    setBusy(true);
    try {
      const result = await generationApi.resumeGeneration();
      if (!mounted.current) return;
      if (!result || !isRenderableConfig(result.config)) throw new Error("恢复的作品配置不完整。");
      const id = result.projectId ?? (await persistProject({ ...result.config,
        ...(result.heroArtwork ? { heroArtwork: result.heroArtwork } : {}),
        ...(result.heroPhoto ? { heroPhoto: result.heroPhoto } : {}) }, undefined, undefined)).id;
      if (result.restoredTaskId) generationApi.clearSavedGeneration(result.restoredTaskId);
      if (mounted.current) router.push(routes.release(id));
    } catch (cause) { setProblem(resumeResultError(cause)); setLegacy(generationApi.canResumeGeneration()); }
    finally { setBusy(false); }
  }
  return <div className="launch-shell">
    {(problem || legacy) && <aside className="journey-recovery">
    {problem && <><p role="alert">{problem}</p><Link href="/upload">重新上传简历</Link></>}
    {legacy && <ProofButton disabled={busy} onClick={resumeLegacy}>{problem ? "重试恢复任务" : "继续恢复历史生成任务"}</ProofButton>}
    </aside>}
    <LaunchPage projectCount={projects.length} offer={offer} onProjects={() => setOpen(true)} />
    <ProjectsDialog open={open} projects={projects} onClose={() => setOpen(false)}
      onSelect={project => router.push(routes.release(project.id))} onDelete={deleteProject} />
  </div>;
}
