import type { CurrentTemplateId } from "../../../../packages/contracts/src/generation-request";

const segment = encodeURIComponent;
const release = (id: string) => `/release/${segment(id)}`;
export const routes = {
  home: "/",
  upload: "/upload",
  editor: (id: string) => `/editor/${segment(id)}`,
  style: (id: string, template?: string) => `/style/${segment(id)}${template ? "?template=" + segment(template) : ""}`,
  release,
  publish: (id: string) => release(id) + "?panel=publish",
  deployment: (id: string, task: string) => release(id) + "?github_deployment=" + segment(task),
  share: (token: string) => "/share/" + segment(token)
};

export function currentTemplate(value?: string | null): CurrentTemplateId {
  return value === "warm-macaron-v1" || value === "cyber-creator-v1" ? value : "pixel-world-v1";
}
