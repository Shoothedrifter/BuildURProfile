import type { TemplateId } from "../../../../packages/contracts/src/config";

export const demoTemplates: readonly { id: TemplateId; name: string; background: string; foreground: string }[] = [
  { id: "cyber-creator-v1", name: "赛博科技", background: "#152337", foreground: "#d6e9ff" },
  { id: "pixel-world-v1", name: "像素世界风", background: "#091d22", foreground: "#d3ff9c" },
  { id: "warm-macaron-v1", name: "暖调马卡龙", background: "#FED2BC", foreground: "#4A3840" }
];
