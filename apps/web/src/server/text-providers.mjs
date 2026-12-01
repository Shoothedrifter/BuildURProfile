// 上传前披露用的文本模型供应商名单。
// 数据源是与 Agent 同名的非密钥变量 RESUME_TEXT_FALLBACKS / RESUME_TEXT_PROVIDER（dev 由 launcher 从根 .env.agent
// 透传给 Web，compose 从根 .env 插值给 web-api）；密钥仍只进 Agent 进程。口径对齐
// apps/agent/src/buildurprofile_agent/providers/text_model.py 的 build_text_model / parse_fallback_candidates。

// provider id → 展示名；Agent 新增 provider 时同步这里，否则披露行会显示原始 id
const LABELS = { openai: "OpenAI", zai: "智谱", siliconflow: "硅基流动" };

export function textProviderLabels(env = process.env) {
  const raw = env.RESUME_TEXT_FALLBACKS?.trim();
  let ids;
  if (raw) {
    // 声明了链就只看链：provider:model 以首个冒号切分，无冒号或 model 为空的项跳过
    ids = raw.split(",").map((item) => {
      const [provider, ...rest] = item.split(":");
      return { provider: provider.trim(), model: rest.join(":").trim() };
    }).filter(({ provider, model }) => provider && model).map(({ provider }) => provider);
  } else {
    // 未声明链：单候选；两项都缺省与 Agent 构造器一致视为 openai
    ids = [env.RESUME_TEXT_PROVIDER?.trim() || "openai"];
  }
  // 未登记的 provider 原样披露而不是吞掉：宁可多显示一个 id，不可漏披露
  return Array.from(new Set(ids), (id) => LABELS[id] ?? id);
}
