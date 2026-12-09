# Python Agent

`apps/agent` 使用 FastAPI 管理进程生命周期和健康接口，worker 经 Node 私有协议领取任务，LangGraph 调用版本化 Skills 生成可编辑配置。无照片路径不调用图像服务。

## 结构与运行

| 路径（相对 `apps/agent`） | 职责 |
| --- | --- |
| `src/buildurprofile_agent/server.py` | FastAPI、checkpoint 和 worker 生命周期 |
| `src/buildurprofile_agent/worker.py` | 消费任务、心跳、取消与错误分类 |
| `src/buildurprofile_agent/graph.py` | LangGraph 节点、条件分支与 Skill 计划 |
| `src/buildurprofile_agent/resume_dual/` | `resume-parse-v8` 渲染、双路提取、融合和私有解析图 |
| `src/buildurprofile_agent/graphs/resume_parse.py` | 已入队的旧版解析任务 |
| `src/buildurprofile_agent/contracts.py` | Python 边界数据模型 |
| `src/buildurprofile_agent/transport/node_api.py` | 带令牌和租约的 Node 客户端 |
| `src/buildurprofile_agent/skills/` | 注册表、评分、设计、内容组装、肖像和 QA |
| `src/buildurprofile_agent/providers/` | 外部图像 API 适配器 |
| `tests/` | 单测、黄金样例、模拟供应商和 Node HTTP 集成 |

本机 `npm run dev` 同时启动此服务；单独运行可使用 `npm run dev:agent` 或在已安装环境中执行 `python -m buildurprofile_agent.server`。令牌、环境文件加载及独立部署要求见[部署说明](../shared/deployment.md)，任务协议见[架构与协议](../shared/architecture.md)。

## Skill 扩展

生成图使用版本化的 `assessment.score`、`design.map`、`design.template`、`resume.compose`、`avatar.cyber`、`avatar.wibi`、`avatar.pixel` 和 `artifact.qa` Skills。`python-agent-v6` 按风格 ID 路由到 `avatar.cyber.v1` 或旧版 `avatar.wibi.v2`。简历格式化 Skill 仅获得文本模型能力，条目边界由提取和融合阶段固定，输出须经来源校验。

简历解析由独立 Worker 领取。checkpoint 仅记录任务元数据。原 PDF、页面图像、提取文字、模型提示与响应不进入 checkpoint 或日志。原件、草稿和来源块由 Web 私有保存。

新任务使用 `resume-parse-v8`。视觉分支用 PyMuPDF 渲染整页，文本分支用 pdfplumber 提取文字和坐标，两路提取与冲突裁判都使用 Agent 的硅基流动 `SILICONFLOW_API_KEY`，默认模型均为 `deepseek-ai/DeepSeek-V4.1-Flash`，请求关闭思考。坐标文本、整页视觉和裁判分别通过 `RESUME_PDF_TEXT_MODEL`、`RESUME_PDF_VISION_MODEL` 和 `RESUME_PDF_JUDGE_MODEL` 覆盖。视觉和裁判使用支持图像输入及 JSON 输出的模型。规则完成直接合并，冲突有界送裁判。扫描件走视觉，单路失败保留可用条目并返回页面提示。融合后的条目交给 `resume.format.v5`，用 `RESUME_TEXT_MODEL` 指定硅基流动文案模型，默认也是 `deepseek-ai/DeepSeek-V4.1-Flash`。设置非空的 `RESUME_TEXT_FALLBACKS` 时，按逗号分隔的 `siliconflow:model` 候选顺序尝试。文案优化每批至多 4 条、合计 6,000 字符，超长单条单独成批（沿用单条输入上限），每份简历最多同时优化 8 批。批次失败或 120 秒阶段预算耗尽时，保留已通过校验的优化，其他条目用带来源的融合原文填充并标记待核对。

文本模型请求的 HTTP 等待与墙钟时间均有 90 秒上限，关闭 SDK 隐式重试。单次格式化操作的候选链共用 90 秒，并按剩余候选数分配等待预算（三个候选初始各约 30 秒，快速失败后未消耗的时间留给后续候选）；候选超时、接口错误或输出校验失败立即切换，不在同一候选上重复采样。压缩过长输出的修正请求仍计入同一候选预算。全部候选超时时保留 `PARSE_TIMEOUT`，由现有任务队列决定是否重试；取消与丢失租约直接取消在途调用，不启动备用候选。Agent 的代码与配置更新需重启进程后生效。

v8 提取和裁判调用使用 60 秒单次请求上限。双路提取阶段共享 135 秒预算，裁判阶段使用 75 秒预算。阶段预算用完时保留已经完成的结果。独立文案优化和作品生成仍使用各自的超时设置。

Agent 将结构化 JSON 日志逐行输出到标准错误。Docker Compose 环境可通过 `docker compose logs agent` 按 `task_id` 追踪任务。默认 `LOG_LEVEL=ERROR` 会记录任务失败、最终分支降级和连续基础设施故障的起点。排查时可在 `.env.agent` 设置 `LOG_LEVEL=WARNING` 查看重试，或设置 `LOG_LEVEL=INFO` 查看阶段耗时及模型用量。健康检查访问日志及成功心跳始终静默。日志只保留诊断字段，供应商原始错误及请求内容不写入日志。

已排队的旧版本任务按各自合同执行。旧版条目划分规则见[历史解析流程](resume-anchored-formatting.md)。

新增 Skill 时，在 `skills/` 实现并注册稳定 ID、版本、输入输出校验、能力、许可和超时，再由图节点显式授予所需能力。新增能力需加入 `KNOWN_CAPABILITIES` 并审查数据边界；不注入支付、数据库、任意 shell 或文件系统对象。外部下载的 `SKILL.md` 不作为可执行指令运行。

修改既有 Skill 合同或输出时，同步升级图与 Node 队列的工作流版本、合同及测试。TS 注册表用于浏览器，Python 图使用独立注册表；评分与映射通过共同黄金样例保证一致性。

## 图像供应商与风格资源

从 [Agent 样例](../../apps/agent/.env.example)准备根 `.env.agent`，或直接注入 Python 进程环境：

| 选项 | 配置与实现 |
| --- | --- |
| 默认 Cloudflare | `IMAGE_PROVIDER=cloudflare`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`；Token 需 Workers AI Read/Edit 权限 |
| 可选 OpenAI | `IMAGE_PROVIDER=openai`、`OPENAI_API_KEY`、可选 `OPENAI_IMAGE_MODEL`；模型可用性需独立验证 |

Cloudflare 图像编辑由 `CLOUDFLARE_IMAGE_MODEL` 配置，默认 `@cf/black-forest-labs/flux-2-klein-4b`，经 `httpx` 发送 multipart REST 请求；调用前把肖像和风格参考图等比缩到 480 像素长边。像素头像特征识别由 `CLOUDFLARE_PIXEL_VISION_MODEL` 配置，默认 `@cf/cloudflare/clef`。覆盖 Cloudflare 模型时使用兼容对应接口输入和输出的模型。

首屏融合会在原图生成后尝试调用 `CLOUDFLARE_CUTOUT_MODEL` 配置的 Cloudflare 抠图模型（默认 `bria/remove-background`），将原图另存为透明人物层。成图先发送给该第三方去背景模型；只从受限 HTTPS 主机下载结果，并按透明度与主体覆盖率验收。失败时保留原图，以设计化海报展示；预览编辑页会提示当前使用完整头像，Agent 日志只记录任务 ID 与 `CUTOUT_*` 错误码，不记录图片或供应商响应正文。透明人物层和原图分别存放在会话私有资产区，导出时都嵌入单文件 HTML。

抠图使用 `IMAGE_PROVIDER=cloudflare`，从根目录 `.env.agent` 读取 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_API_TOKEN`。请求发送到 Cloudflare 的 `/client/v4/accounts/{account_id}/ai/run`，API Token 需要该账户的 Workers AI 权限。Bria 属于第三方模型，Cloudflare 默认 AI Gateway 通过 Unified Billing 扣除预付额度，可使用同一 Cloudflare Token。收到 HTTP 402 时记为 `CUTOUT_BILLING_REQUIRED`。补充该账户的额度后重新生成。已有任务若没有 `cutout_asset_id`，原图海报仍会使用原图。 [Cloudflare REST API](https://developers.cloudflare.com/ai-gateway/usage/rest-api/) · [Bria 模型说明](https://developers.cloudflare.com/ai/models/bria/remove-background/)

新赛博头像使用仓库内置的 `cyber-lofi-print-v1` 配方，通过私有租约接口交给 `python-agent-v6` 执行。保存后随作品用于单文件 HTML 导出和正式分享。

仅在需要处理旧版已入队肖像任务时，运行 `npm run setup:avatar` 安装固定提交 `17880b82ea35c1fe1ec4b8f907a053d314df464f` 的 Wibi 资源到私有 `data/wibi-style-pinned/`。旧赛博任务使用「低清晰印刷感动漫」，采用极近景构图。旧版「复古扁平动画头」配方仅供已入队任务兼容读取。Node 校验资源哈希后，通过有效租约把配方交给 Python。

像素世界风的基础作品使用 `python-agent-v7`，由 `design.template.v2`、`resume.compose.v5` 和 `artifact.qa.v4` 生成。新的像素头像任务使用 `python-agent-v11` 和 `avatar.pixel.v5`。Cloudflare Workers AI Clef 分别识别发长、扎发、刘海、发色和可见配饰，并单独确认过肩发束、碎刘海和脸侧分层。确认有过肩发束时使用长发；确认有碎刘海可细化齐刘海或补足未确认的刘海。脸侧分层只应用于长发散发造型。Agent 使用固定图层和同一角色底稿，发色支持深色、暖棕、粉、红、紫、蓝、金、灰白。头颈配饰的显示取决于已打包素材。同一次识别还判断上半身外层衣服主色，覆盖肩部和胸前；外套优先于内搭，多色或花纹衣服只在有明确主色时选色，裁切、遮挡、暗光或不确定时保留默认白衣。支持黑、灰、白、米、棕、红、橙、黄、绿、青、蓝、藏蓝、紫、粉。Agent 只在固定服装蒙版内按原衣料明暗换色，皮肤、五官、透明轮廓和覆盖衣服的头发保持不变。蒙版位于 `resources/pixel-avatar-v4/allow-clothing.png`，由 v1 固定底稿 y≥823 的衣料色块生成，SHA-256 固定在合成模块中；旧保护蒙版不变。已入队的 v7、v8、v9、v10 任务分别使用 `avatar.pixel.v1`、`avatar.pixel.v2`、`avatar.pixel.v3`、`avatar.pixel.v4`。

照片字节、识别分布、响应正文和供应商密钥只用于当前操作。分层任务复用有效候选时省去识别调用。已绑定候选到期或照片到期时提示重新选照片。超时、取消与有限重试规则见[架构与协议](../shared/architecture.md)。

新像素头像任务在本地和生产共用 `PIXEL_AVATAR_ENABLED` 开关。启用后没有应用内次数上限，Cloudflare Workers AI 的额度和计费仍然生效；生产部署应监控用量与错误率。

## 验证与上线门槛

在仓库根目录执行：

```sh
uv sync --project apps/agent --frozen --extra test
npm run test:contracts
npm run test:agent
```

覆盖 Python Skills、完整图、TS/Python 规则对照、模拟图像响应及 Node 私有接口。真实图像 API 需要单独验收，模拟测试不能证明人物相似度、内容安全或供应商费用。

像素世界风的原创 v10 / v11 个人头像可用于会话内编辑预览与单文件 HTML 导出。Web 交付端核验资产来源、有效期与会话归属后内嵌图片，公开分享仍使用模板默认角色。

生产启用像素头像后，使用合成肖像验证供应商访问、输出质量和用量。文件格式校验不能替代视觉验收。

## 确认内容 v4

新 Agent 简历生成使用 `python-agent-v4`、`GenerationBriefV3` 和 `DesignConfigV3`。`resume.compose.v4` 只验证并透传按用户确认顺序排列的 `resume-v3` 条目、事实和补充内容；不再调用模型重写，图片只有稳定 ID。`artifact.qa.v3` 验证新合同，图同时检查最终 content 与确认 brief 完全一致。旧版肖像任务仅保留已入队任务的兼容。

Worker 同时消费旧 `python-agent-v2/v3`，其合同及黄金样例保持原语义。新旧版本混用明确失败。Schema 导出、`agent-golden.v3.json` 和 Node HTTP ↔ Python 图的合成测试覆盖新版合同与免费项目创建，不需要真实模型或支付凭据。

透明人物层验收兼容近景肖像：主体覆盖率为 14%–97%，至少 5% 周界采样为透明背景，并检查画面中心保留主体。不再要求两个顶角都透明，帽子或头发可触及顶角；仍拒绝完全不透明、完全透明和只有零星透明像素的结果。已有 HTML 缺失透明层时不会自动补齐，需要重新生成或用有效透明资产重新导出。
