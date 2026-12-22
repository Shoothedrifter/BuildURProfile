"use client";

import Link from "next/link";

export default function ReleaseError({ reset }: { reset: () => void }) {
  return <main className="proof-step-page">
    <p role="alert">暂时无法显示作品。</p>
    <button type="button" onClick={reset}>重试</button>
    <Link href="/">返回首页</Link>
  </main>;
}
