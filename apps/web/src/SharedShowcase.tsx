"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { DesignConfig } from "../../../packages/contracts/src/config";
import { ShowcasePage } from "./ShowcasePage";
import { paymentApi } from "./lib/paymentApi";
import { useTouchInput } from "./useProjectList";

export default function SharedShowcase({ token }: { token: string }) {
  const [config, setConfig] = useState<DesignConfig | null>();
  const isTouch = useTouchInput();
  useEffect(() => {
    let active = true;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) { setConfig(null); return; }
    void paymentApi.readShare(token).then(result => {
      if (active) setConfig(result.config);
    }).catch(() => { if (active) setConfig(null); });
    return () => { active = false; };
  }, [token]);
  if (config === undefined) return <main className="share-unavailable proof-share-unavailable" role="status">正在读取分享作品…</main>;
  if (config) return <ShowcasePage config={config} preserveShareHash touchDowngraded={isTouch}
    resolveResumeImage={id => `/api/shares/${encodeURIComponent(token)}/media/${encodeURIComponent(id)}`} />;
  return <main className="share-unavailable proof-share-unavailable">
    <div className="builder-brand"><span>b<span>u</span>.</span><strong>BUILD YOUR PROFILE</strong></div>
    <h1>分享链接已失效</h1>
    <p>该链接已失效，作品可能已被撤销分享或删除。</p>
    <Link className="proof-button proof-button--primary" href="/">返回生成器 →</Link>
  </main>;
}
