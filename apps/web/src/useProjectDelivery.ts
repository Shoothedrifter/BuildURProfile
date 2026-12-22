import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { DesignConfig } from "../../../packages/contracts/src/config";
import type { DeliveryAction } from "./components/ReleaseView";
import { type Offer, type OwnedProject, paymentApi, submitAlipayForm } from "./lib/paymentApi";
import { publicationSnapshot } from "./lib/publication";
import { routes } from "./lib/routes";
import { resumeResultError } from "./projectPersistence";
import { takeReleaseNotice } from "./lib/releaseNotice";

type DeliveryOptions = {
  projectId: string;
  offer: Offer | null;
  setOffer: (offer: Offer) => void;
  setProjectPaid: (paid: boolean) => void;
  saveProject: () => Promise<OwnedProject>;
  exporting: boolean;
  setExporting: (busy: boolean) => void;
  setResultError: (message: string) => void;
};

export function useProjectDelivery({ projectId, offer, setOffer, setProjectPaid, saveProject,
  exporting, setExporting, setResultError }: DeliveryOptions) {
  const router = useRouter();
  const pushedPanel = useRef(false);
  const [restoredDelivery, setRestoredDelivery] = useState(false);
  const [share, setShare] = useState<{ id: string; url: string; expiresAt: number | null; updated?: boolean } | null>(null);
  const [savedShares, setSavedShares] = useState<Array<{ id: string; url: string; expiresAt: number | null }>>([]);
  const [quotedAmountYuan, setQuotedAmountYuan] = useState<string | null>(null);
  const [paymentIntent, setPaymentIntent] = useState<DeliveryAction | null>(null);
  const [shareSnapshot, setShareSnapshot] = useState("");

  function restoreDelivery(project: OwnedProject) {
    void syncShares(projectId).catch(() => {});
    const notice = takeReleaseNotice(projectId);
    if (notice?.message) setResultError(notice.message);
    if (notice?.payment) {
      setRestoredDelivery(true);
      setPaymentIntent("share");
      setQuotedAmountYuan(project.pendingAmountFen ? (project.pendingAmountFen / 100).toFixed(2) : null);
      const published = notice.published;
      if (published) {
        setShare({ ...published, id: published.token });
        setShareSnapshot(published.revision === project.revision ? publicationSnapshot(project.config) : "");
      }
    }
    return notice?.github;
  }

  const syncShares = async (id: string) => {
    const links = await paymentApi.shares(id);
    setSavedShares(links.map((link) => ({
      id: link.token,
      url: `${window.location.origin}${routes.share(link.token)}`,
      expiresAt: link.expires_at
    })));
  };

  const deliver = async (id: string, action: DeliveryAction, config: DesignConfig) => {
    if (action === "share") {
      const next = await paymentApi.publish(id);
      setShare({
        id: next.token,
        url: next.url.startsWith("http") ? next.url : `${window.location.origin}${routes.share(next.token)}`,
        expiresAt: next.expiresAt, updated: next.updated
      });
      setShareSnapshot(publicationSnapshot(config));
      await syncShares(id);
    } else {
      let pixelAvatarAssetId: string | undefined;
      if ("templateId" in config && config.templateId === "pixel-world-v1" && config.heroArtwork
        && !config.heroArtwork.assetUrl.startsWith("data:image/")) {
        pixelAvatarAssetId = /^\/api\/hero-assets\/([a-f0-9-]{36})$/i.exec(config.heroArtwork.assetUrl)?.[1];
        if (!pixelAvatarAssetId) throw new Error("个人像素头像无法导出，请重新生成后重试。");
      }
      const download = pixelAvatarAssetId ? await paymentApi.export(id, pixelAvatarAssetId) : await paymentApi.export(id);
      const response = await fetch(download.url, { credentials: "same-origin" });
      if (!response.ok) throw new Error("导出文件生成失败，请重试。");
      const url = URL.createObjectURL(await response.blob());
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = "buildurprofile-site.html";
        document.body.append(link);
        link.click();
        link.remove();
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
    }
  };

  const requestDelivery = async (action: DeliveryAction, confirmed = false) => {
    if (exporting) return;
    if (action === "share") {
      setPaymentIntent(action);
      if (!confirmed) {
        pushedPanel.current = true;
        router.push(routes.publish(projectId), { scroll: false });
        return;
      }
    }
    setExporting(true);
    setResultError("");
    try {
      const project = await saveProject();
      if (action === "export") {
        await deliver(project.id, action, project.config);
        return;
      }
      const checked = !project.paid && project.pendingAmountFen ? await paymentApi.reconcile(project.id) : project;
      setProjectPaid(checked.paid);
      if (checked.paid) {
        await deliver(project.id, action, project.config);
      } else {
        const currentOffer = await paymentApi.offer();
        setOffer(currentOffer);
        setQuotedAmountYuan(checked.pendingAmountFen ? (checked.pendingAmountFen / 100).toFixed(2) : currentOffer.priceYuan);
      }
    } catch (cause) {
      setResultError(resumeResultError(cause));
    } finally {
      setExporting(false);
    }
  };

  const startPayment = async () => {
    if (!paymentIntent || exporting) return;
    setExporting(true);
    setResultError("");
    try {
      const project = await saveProject();
      const result = await paymentApi.checkout(project.id, paymentIntent);
      if (result.alreadyPaid) {
        setProjectPaid(true);
        await deliver(project.id, paymentIntent, project.config);
      } else {
        if (result.amountYuan !== quotedAmountYuan) {
          setQuotedAmountYuan(result.amountYuan ?? null);
          throw new Error("订单金额已更新，请确认当前价格后重试。");
        }
        if (!result.paymentHtml) throw new Error("支付宝支付表单缺失。");
        if (!offer?.mode) throw new Error("支付宝支付环境未配置。");
        submitAlipayForm(result.paymentHtml, offer.mode);
      }
    } catch (cause) {
      setResultError(cause instanceof Error ? cause.message : "启动支付失败，请重试。");
    } finally {
      setExporting(false);
    }
  };

  const checkEntitlement = async () => {
    if (!paymentIntent || exporting) return;
    setExporting(true);
    setResultError("");
    try {
      const project = await saveProject();
      const checked = await paymentApi.reconcile(project.id);

      setProjectPaid(checked.paid);
      const currentOffer = await paymentApi.offer();
      setOffer(currentOffer);
      setQuotedAmountYuan(checked.pendingAmountFen ? (checked.pendingAmountFen / 100).toFixed(2) : currentOffer.priceYuan);
      if (!checked.paid) {
        setResultError("尚未检测到当前项目的有效权益，请先完成支付。");
        return;
      }
      await deliver(checked.id, paymentIntent, checked.config);
    } catch (cause) {
      setResultError(cause instanceof Error ? cause.message : "权益检查失败，请重试。");
    } finally {
      setExporting(false);
    }
  };

  const copyShare = async () => {
    if (!share) return;
    try {
      const [project, links] = await Promise.all([paymentApi.project(projectId), paymentApi.shares(projectId)]);
      if (!project.paid || !links.some((link) => link.token === share.id)) {
        setShare(null);
        throw new Error("当前分享链接已失效，请重新发布。");
      }
      if (!navigator.clipboard?.writeText) throw new Error("当前浏览器无法自动复制，请选中链接手动复制。");
      await navigator.clipboard.writeText(share.url);
      setResultError("");
    } catch (cause) {
      setResultError(cause instanceof Error ? cause.message : "复制失败，请选中链接手动复制。");
    }
  };

  const removeSavedShare = async (id: string) => {
    try {
      await paymentApi.revoke(projectId, id);
      await syncShares(projectId);
      if (share?.id === id) {
        setShare(null);
        setShareSnapshot("");
      }
      setResultError("");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "撤销分享链接失败，请重试。";
      setResultError(message);
    }
  };

  return {
    restoreDelivery, setRestoredDelivery,
    panel: {
      share, savedShares, quotedAmountYuan, paymentIntent, restoredDelivery, shareSnapshot,
      onRequestDelivery: (action: DeliveryAction) => void requestDelivery(action),
      onConfirmPublish: () => void requestDelivery("share", true),
      onStartPayment: () => void startPayment(),
      onCheckEntitlement: () => void checkEntitlement(),
      onCopyShare: () => void copyShare(),
      onRemoveShare: () => { if (share) void removeSavedShare(share.id); },
      onRemoveSavedShare: (id: string) => void removeSavedShare(id),
      onReturnToEditor: () => {
        if (pushedPanel.current) router.back();
        else router.replace(routes.release(projectId), { scroll: false });
      }
    }
  };
}
