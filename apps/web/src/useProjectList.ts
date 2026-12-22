import { useEffect, useState } from "react";
import { paymentApi, type Offer, type OwnedProject } from "./lib/paymentApi";
import type { DesignConfig } from "../../../packages/contracts/src/config";
import type { ResumeDraftV2 } from "../../../packages/contracts/src/resume-draft";

export const pendingEdits = new Map<string, { revision: number; draft: ResumeDraftV2 | null; config: DesignConfig }>();

export function useProjectList() {
  const [projects, setProjects] = useState<OwnedProject[]>([]);
  const [offer, setOffer] = useState<Offer | null>(null);
  useEffect(() => {
    let active = true;
    void paymentApi.offer().then(value => { if (active) setOffer(value); }).catch(() => {});
    void paymentApi.projects().then(value => { if (active) setProjects(value); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const deleteProject = async (project: OwnedProject) => {
    await paymentApi.deleteProject(project.id);
    pendingEdits.delete(project.id);
    setProjects(previous => previous.filter(item => item.id !== project.id));
  };
  return { projects, setProjects, offer, setOffer, deleteProject };
}

function touchInput(): boolean {
  return typeof navigator !== "undefined" && (navigator.maxTouchPoints > 0 ||
    (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) || false);
}

export function useTouchInput() {
  const [isTouch, setIsTouch] = useState(false);
  useEffect(() => {
    setIsTouch(touchInput());
    const onTouch = () => setIsTouch(true);
    window.addEventListener("touchstart", onTouch, { passive: true, once: true });
    return () => window.removeEventListener("touchstart", onTouch);
  }, []);
  return isTouch;
}
