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

  return <div className="journey-engagement">
    <span className="journey-counter" role="group" aria-label={`浏览量：${views ?? "暂不可用"}`} title={`浏览量：${views ?? "暂不可用"}`}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" /><circle cx="12" cy="12" r="2.5" /></svg>
      <span aria-hidden="true">{views === null ? "—" : numberFormat.format(views)}</span>
    </span>
    <button className="journey-counter journey-reaction" type="button" disabled={likes === null || busy}
      aria-label={`点赞，${likes === null ? "数量暂不可用" : `${likes} 个赞`}`} aria-pressed={liked}
      title={likes === null ? "点赞暂不可用" : liked ? `取消点赞（${likes}）` : `点赞（${likes}）`}
      onClick={toggleReaction}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5 4.1 12.7a4.8 4.8 0 0 1 6.8-6.8L12 7l1.1-1.1a4.8 4.8 0 0 1 6.8 6.8L12 20.5Z" /></svg>
      <span aria-hidden="true">{likes === null ? "—" : numberFormat.format(likes)}</span>
    </button>
    <span role="status" className="journey-reaction-status">{error}</span>
  </div>;
}
