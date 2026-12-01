import { test } from "node:test";
import assert from "node:assert/strict";
import { textProviderLabels } from "../../web/src/server/text-providers.mjs";

// Agent 的 RESUME_TEXT_FALLBACKS（provider:model 逗号分隔）→ 去重后的供应商展示名，保持声明顺序
test("textProviderLabels 按 fallback 链列出供应商并去重、映射为展示名", () => {
  assert.deepEqual(
    textProviderLabels({ RESUME_TEXT_FALLBACKS: "openai:deepseek-v4,zai:glm-5.3, openai:qwen,siliconflow:Qwen3" }),
    ["OpenAI", "智谱", "硅基流动"]);
});

test("textProviderLabels 未配置 fallback 链时退回 RESUME_TEXT_PROVIDER", () => {
  assert.deepEqual(textProviderLabels({ RESUME_TEXT_PROVIDER: "zai" }), ["智谱"]);
  // 空白链等同未配置
  assert.deepEqual(textProviderLabels({ RESUME_TEXT_FALLBACKS: "  ", RESUME_TEXT_PROVIDER: "siliconflow" }), ["硅基流动"]);
});

// 与 Agent 构造器默认一致：两边都没配即 openai
test("textProviderLabels 两项都缺省时为 OpenAI（Agent 默认 provider）", () => {
  assert.deepEqual(textProviderLabels({}), ["OpenAI"]);
});

// 未登记的 provider 原样披露而不是吞掉：Agent 将来新增 provider 而映射表漏更新时，宁可多显示一个 id，不可漏披露
test("textProviderLabels 对未登记的 provider 原样输出", () => {
  assert.deepEqual(textProviderLabels({ RESUME_TEXT_FALLBACKS: "deepseek:deepseek-chat,openai:x" }), ["deepseek", "OpenAI"]);
});

// 坏项口径与 Agent parse_fallback_candidates 一致：无冒号或 model 为空的项跳过；
// 声明了链却全部无效时返回空数组（Agent 此时 CONFIG_MISSING），不再回退单候选
test("textProviderLabels 跳过无冒号或无 model 的坏项，链全坏时为空", () => {
  assert.deepEqual(textProviderLabels({ RESUME_TEXT_FALLBACKS: " ,zai:,openai" }), []);
  assert.deepEqual(textProviderLabels({ RESUME_TEXT_FALLBACKS: " ,zai:,", RESUME_TEXT_PROVIDER: "zai" }), []);
});
