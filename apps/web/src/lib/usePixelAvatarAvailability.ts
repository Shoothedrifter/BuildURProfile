import { useEffect, useState } from "react";
import { generationApi } from "./generationApi";

export type PixelAvatarAvailability = "loading" | "enabled" | "disabled" | "error";

export function usePixelAvatarAvailability(): PixelAvatarAvailability {
  const [availability, setAvailability] = useState<PixelAvatarAvailability>("loading");
  useEffect(() => {
    let active = true;
    void generationApi.pixelAvatarEnabled().then(enabled => {
      if (active) setAvailability(enabled ? "enabled" : "disabled");
    }).catch(() => {
      if (active) setAvailability("error");
    });
    return () => { active = false; };
  }, []);
  return availability;
}

export function pixelAvatarUnavailableMessage(availability: PixelAvatarAvailability): string {
  if (availability === "loading") return "正在检查像素头像是否可用…";
  if (availability === "error") return "无法确认像素头像是否可用，请刷新重试。";
  return "当前部署未启用像素头像生成。";
}
