"use client";

import type { ReactNode } from "react";
import { WorkflowChrome, WorkflowProgress } from "./BuilderChrome";
import type { WorkflowPhase, WorkflowStepTarget } from "./BuilderChrome";

export function AgentChrome({ phase, backHref, backLabel, steps, actions, children }: {
  phase: WorkflowPhase;
  backHref: string;
  backLabel: string;
  steps?: Partial<Record<number, WorkflowStepTarget>>;
  // 提供时替换默认的单独返回按钮：编辑器页把返回 / 保存 / 重新解析一并放进顶栏
  actions?: ReactNode;
  children: ReactNode;
}) {
  return <WorkflowChrome
    action={actions ?? <a className="proof-button" href={backHref}>{backLabel}</a>}
    progress={<WorkflowProgress phase={phase} targets={steps} />}>
    {children}
  </WorkflowChrome>;
}
