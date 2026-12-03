"use client";

import { useEffect, useRef, useState } from "react";

const endpoint = "https://waline.marshuni.fun/api/article";
const path = "/buildurprofile/";
const storageKey = "buildurprofile:home-liked";
const countsUrl = `${endpoint}?${new URLSearchParams({ path, type: "time,reaction0" })}`;
const viewsByDocument = new WeakMap<Document, Promise<number | null>>();
const numberFormat = new Intl.NumberFormat("zh-CN", { notation: "compact" });
type Counter = "time" | "reaction0";
let rememberedLike = false;
let pendingReaction: Promise<number> | undefined;

async function request(url: string, options?: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "origin",
    cache: "no-store",
    signal: AbortSignal.timeout(6000),
    ...options,
  });
  if (!response.ok) throw new Error("Waline request failed");
  const { errno, data } = await response.json();
  if (errno !== 0) throw new Error("Waline counter unavailable");
  return data;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function update(type: Counter, action: "inc" | "desc"): Promise<number> {
  const data = await request(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, type, action }),
  });
  const row = Array.isArray(data) ? data[0] : data;
  const value = count(row && typeof row === "object" ? row[type] : row);
  if (value === null) throw new Error("Invalid Waline counter");
  return value;
}

function readLike(): boolean {
  try { return localStorage.getItem(storageKey) === "1"; } catch { return rememberedLike; }
}

function saveLike(liked: boolean) {
  rememberedLike = liked;
  try {
    if (liked) localStorage.setItem(storageKey, "1");
    else localStorage.removeItem(storageKey);
  } catch {}
}

export function HomeEngagement() {
  const [views, setViews] = useState<number | null>(null);
  const [likes, setLikes] = useState<number | null>(null);
  const [liked, setLiked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    let started = false;
    setLiked(readLike());
    const load = async () => {
      if (started || document.hidden || window.location.pathname !== "/" || window.location.hash.startsWith("#share=")) return;
      started = true;
      const previous = viewsByDocument.get(document);
      const visit = previous ?? update("time", "inc").catch(() => null);
      viewsByDocument.set(document, visit);
      const viewCount = await visit;
      if (active) setViews(viewCount);
      await pendingReaction?.catch(() => {});
      if (!active) return;
      setLiked(readLike());
      try {
        const data = await request(countsUrl);
        if (!active || !Array.isArray(data)) return;
        setViews(count(data[0]?.time) ?? viewCount);
        setLikes(count(data[0]?.reaction0));
      } catch {}
    };
    void load();
    document.addEventListener("visibilitychange", load);
    return () => {
      active = false;
      mounted.current = false;
      document.removeEventListener("visibilitychange", load);
    };
  }, []);

  async function toggleReaction() {
    if (likes === null || pendingReaction) return;
    const nextLiked = !readLike();
    setBusy(true);
    setError("");
    pendingReaction = update("reaction0", nextLiked ? "inc" : "desc").then(value => {
      saveLike(nextLiked);
      return value;
    });
    try {
      const value = await pendingReaction;
      if (!mounted.current) return;
      setLiked(nextLiked);
      setLikes(value);
    } catch {
      if (mounted.current) setError(nextLiked ? "点赞未确认，请稍后重试。" : "取消点赞未确认，请稍后重试。");
    } finally {
      pendingReaction = undefined;
      if (mounted.current) setBusy(false);
    }
  }

  return <section className="journey-support" aria-labelledby="journey-support-title">
    <div className="journey-support-row">
      <div className="journey-support-copy"><h2 id="journey-support-title">喜欢这个创作方式？</h2><p>点个赞，给我们一点鼓励。</p></div>
      <div className="journey-support-actions">
        <span className="journey-support-visits" role="group" aria-label={`浏览量：${views ?? "暂不可用"}`}>
          {views === null ? "访问量暂不可用" : `${numberFormat.format(views)} 次访问`}
        </span>
        <button className="journey-support-like" type="button" disabled={likes === null || busy}
          aria-label={`${liked ? "取消点赞支持" : "点赞支持"}，${likes === null ? "数量暂不可用" : `${likes} 个赞`}`}
          aria-pressed={liked} aria-busy={busy} onClick={toggleReaction}>
          <span className="journey-support-heart" aria-hidden="true">{liked ? "♥" : "♡"}</span>
          <span>{busy ? "确认中…" : liked ? "已点赞" : "点赞支持"}</span>
          <span aria-hidden="true"> · {likes === null ? "—" : numberFormat.format(likes)}</span>
        </button>
      </div>
    </div>
    <p role="status" className="journey-support-status">{error}</p>
  </section>;
}
