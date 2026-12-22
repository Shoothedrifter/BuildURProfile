"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { WorkflowProgress } from "../../../components/BuilderChrome";
import { useRouter } from "next/navigation";
import { paymentApi, type OwnedProject } from "../../../lib/paymentApi";
import { notifyRelease } from "../../../lib/releaseNotice";
import { routes } from "../../../lib/routes";
import { isRenderableConfig, resumeResultError } from "../../../projectPersistence";

export default function PaymentReturnPage() {
  const router = useRouter();
  const [error, setError] = useState("");
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("project_id");
    if (!id) { setError("支付返回缺少项目编号，请从我的项目重新打开作品。"); return; }
    const clean = "/payment/return?project_id=" + encodeURIComponent(id);
    if (location.pathname + location.search + location.hash !== clean) history.replaceState(history.state, "", clean);
    let active = true;
    void Promise.resolve().then(async () => {
      if (!active) return;
      let project: OwnedProject;
      let message = "";
      try { project = await paymentApi.reconcile(id); }
      catch (cause) {
        if (!active) return;
        message = resumeResultError(cause) + "。作品草稿已保留，请重试原操作。";
        project = await paymentApi.project(id);
      }
      if (!active) return;
      if (project.id !== id || !isRenderableConfig(project.config)) throw new Error("支付返回的作品配置不完整，请从我的项目重新打开作品。");
      const github = project.pendingAction === "github-pages";
      const payment = project.pendingAction === "share";
      let published = null;
      if (!message && !project.paid) message = "付款尚未确认。作品草稿已保留，稍后可重试或再次查单。";
      if (!message && project.paid) {
        try {
          if (payment) published = await paymentApi.completePaidShare(id);
          if (project.pendingAction === "export") {
            const download = await paymentApi.export(id);
            if (active) {
              const link = document.createElement("a");
              link.href = download.url;
              link.download = "buildurprofile-site.html";
              link.click();
            }
          }
        } catch (cause) { message = resumeResultError(cause); }
      }
      if (!active) return;
      notifyRelease(id, { message, github, payment, published: published ?? undefined });
      router.replace(payment && (published || message) ? routes.publish(id) : routes.release(id));
    }).catch(cause => { if (active) setError(resumeResultError(cause)); });
    return () => { active = false; };
  }, [router]);
  return <main className="proof-step-page">
    <WorkflowProgress phase="result" />
    <h1>04 网站预览与轻量编辑</h1>
    {error ? <><p role="alert">{error}</p><Link href="/">返回首页</Link></>
      : <p role="status">正在核实付款并恢复作品…</p>}
  </main>;
}
