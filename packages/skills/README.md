# Skills 包

此包提供 TS Skill 注册表、历史任务评分与固定模板设计规则、公共肖像风格目录，以及仅服务端可用的固定资源校验。Python LangGraph 使用自身的 `apps/agent/src/buildurprofile_agent/skills/registry.py`，不执行此 TS 注册表。

## 入口与边界

| 文件 | 用途 |
| --- | --- |
| `src/registry.ts` | 浏览器安全的 Skill 注册表，支持版本、输入输出、运行位置、能力、超时与许可校验 |
| `src/assessment.ts`、`src/mapping.ts` | 确定性评分和设计映射规则 |
| `src/avatar-catalog.ts` | 浏览器可用的双风格目录 |

浏览器使用服务端保存的草稿生成作品。当前任务由 Python 注册表执行。TS 和 Python 的共享规则通过黄金样例验证。

`run` 在超时后中止信号；`runSync` 只能在同步函数返回后检查耗时，不能中断同步执行。能力实现须遵守取消信号或自行限制耗时。

## 固定资源与扩展

赛博头像的固定配方与参考图由服务端校验，配方返回来源与许可元数据。

新增 Skill 需定义稳定 ID、版本、输入输出、运行位置、允许能力、超时与许可，并测试非法输入、缺失能力和越权调用。不得开放支付、会话密钥、任意 shell 或不受限文件系统访问。

在根目录运行 `npm run test:skills`；涉及跨语言规则时再运行 `npm run test:agent`。图像供应商与风格资源见 [Agent 说明](../../docs/agent/README.md)。
