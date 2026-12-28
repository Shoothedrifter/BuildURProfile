# Python Agent

`apps/agent` 使用 FastAPI 管理进程生命周期和健康接口，worker 经 Node 私有协议领取任务，LangGraph 调用版本化 Skills 生成可编辑配置。无照片路径不调用图像服务。

## 结构与运行

| 路径（相对 `apps/agent`） | 职责 |
| --- | --- |
| `src/buildurprofile_agent/server.py` | FastAPI、checkpoint 和 worker 生命周期 |
| `src/buildurprofile_agent/worker.py` | 消费任务、心跳、取消与错误分类 |
| `src/buildurprofile_agent/graph.py` | LangGraph 节点、条件分支与 Skill 计划 |
| `src/buildurprofile_agent/resume_joint/` | `resume-parse-v9` 联合推理、校验和私有解析图 |
| `src/buildurprofile_agent/contracts.py` | Python 边界数据模型 |
| `src/buildurprofile_agent/transport/node_api.py` | 带令牌和租约的 Node 客户端 |
| `src/buildurprofile_agent/skills/` | 注册表、模板映射、内容组装、肖像和 QA |
| `src/buildurprofile_agent/providers/` | 外部图像 API 适配器 |
| `tests/` | 单测、黄金样例、模拟供应商和 Node HTTP 集成 |

本机 `npm run dev` 同时启动此服务；单独运行可使用 `npm run dev:agent` 或在已安装环境中执行 `python -m buildurprofile_agent.server`。令牌、环境文件加载及独立部署要求见[部署说明](../shared/deployment.md)，任务协议见[架构与协议](../shared/architecture.md)。

## Skill 扩展

基础作品统一由 `python-agent-v12` 调用 `design.template.v2`、`resume.compose.v5` 和 `artifact.qa.v4` 生成。赛博和像素头像任务分别使用 `python-agent-v13` 的 `avatar.cyber.v2` 和 `python-agent-v11` 的 `avatar.pixel.v5`。简历格式化 Skill 仅获得文本模型能力，提取和融合阶段固定条目边界，输出须经来源校验。

简历解析由独立 Worker 领取。checkpoint 仅记录任务元数据。原 PDF、页面图像、提取文字、模型提示与响应不进入 checkpoint 或日志。原件、草稿和来源块由 Web 私有保存。

新任务使用 `resume-parse-v9`。PyMuPDF 渲染整页，pdfplumber 提取带坐标的文字。Agent 将全部页面图像、文本块和 JSON Schema 送入一次硅基流动多模态请求，模型直接提取十个栏目并生成呈现摘要。可提取文字优先引用块 ID，由 Agent 直接拼接详情原文。扫描页以整页图像转录。普通条目的标题、摘要和可核对的原文摘录分别填入 `title`、`details`、`sourceText`。只在本地容量检查超限时按相邻页码分批，每批最多两页，最多并行两批。程序校验后按页序整合。有效的原生块可替代无法回源的模型摘录，无法核对的日期会省略，部分无效引用会丢弃并标记相关条目待核对。条目缺少有效来源或页面覆盖不全时，整份任务失败。

模型默认 `deepseek-ai/DeepSeek-V4.1-Flash`，可用 `RESUME_PDF_MODEL` 配置。启用思考和 JSON 模式，并在本地校验响应。默认模型发送 `high` 思考强度，显式留空 `RESUME_PDF_REASONING_EFFORT=` 可采用供应商的思考默认值。自定义模型确认支持后可显式设置 `RESUME_PDF_REASONING_EFFORT=high`。单请求墙钟与 HTTP 超时默认 180 秒，可通过 `RESUME_PDF_TIMEOUT_SECONDS` 调整。请求体和文本的本地初始预算分别为 8 MiB 和 128 KiB。任务仅能领取一次，失败后由用户显式重试；取消或失去租约会取消在途调用。`SILICONFLOW_API_KEYS` 按序组成主备池：401 / 402 / 403 / 429 时同一批次换下一个 Key 重发，被切走的 Key 在 401 / 402 / 403 后冷却 `SILICONFLOW_KEY_COOLDOWN_SECONDS`（默认 24 小时，可调）、429 后固定冷却 60 秒，到期自动回切；全部冷却时放行最早到期的 Key，每个 Key 每次请求至多试一次。池状态只在进程内存，重启 Agent 归零；日志只记 Key 序号。默认 `LOG_LEVEL=ERROR` 只输出穷尽事件，查看切换与恢复事件需 `LOG_LEVEL=WARNING`。Agent 的配置更新需重启进程。

Agent 将结构化 JSON 日志逐行输出到标准错误。Docker Compose 环境可通过 `docker compose logs agent` 按 `task_id` 追踪任务。默认 `LOG_LEVEL=ERROR` 会记录任务失败、连续基础设施故障的起点。解析输出校验通过 `resume_output_validation` 记录失败规则、栏目、条目序号、页码、引用序号和处理动作。默认级别显示导致任务中止的校验错误。设置 `LOG_LEVEL=WARNING` 可查看已修复的引用和日期问题，设置 `LOG_LEVEL=INFO` 可查看阶段耗时。健康检查访问日志及成功心跳始终静默。日志只保留诊断字段，供应商原始错误及请求内容不写入日志。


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

赛博风格 ID 为 `cyber-lofi-print-v1`。新任务使用 `python-agent-v13` 和配方 `2.0.0`，复用旧版的长摘要、Wibi 风格正文和对应供应商的完整提示词，仅上传用户肖像一张。已入队的 `python-agent-v6` 任务仍使用配方 `1.0.0`。保存项目后，预览、分享和单文件 HTML 使用已保存的头像。

风格正文来自 @威比 Hunter Wei. 的 `lofi-print-anime` 1.0.2。应用内置了该正文，并在模型请求中加入 BuildURProfile 的肖像说明和摘要。原作者、来源及付费产品使用条款见 [NOTICE](../../packages/skills/third_party/lofi-print-anime/NOTICE) 和 [LICENSE](../../packages/skills/third_party/lofi-print-anime/LICENSE)。


像素世界风基础作品由 `python-agent-v12` 生成。新的像素头像任务使用 `python-agent-v11` 和 `avatar.pixel.v5`。Cloudflare Workers AI Clef 分别识别发长、扎发、刘海、发色和可见配饰，并单独确认过肩发束、碎刘海和脸侧分层。确认有过肩发束时使用长发；确认有碎刘海可细化齐刘海或补足未确认的刘海。脸侧分层只应用于长发散发造型。Agent 使用固定图层和同一角色底稿，发色支持深色、暖棕、粉、红、紫、蓝、金、灰白。头颈配饰的显示取决于已打包素材。同一次识别还判断上半身外层衣服主色，覆盖肩部和胸前；外套优先于内搭，多色或花纹衣服只在有明确主色时选色，裁切、遮挡、暗光或不确定时保留默认白衣。支持黑、灰、白、米、棕、红、橙、黄、绿、青、蓝、藏蓝、紫、粉。Agent 只在固定服装蒙版内按原衣料明暗换色，皮肤、五官、透明轮廓和覆盖衣服的头发保持不变。蒙版位于 `resources/pixel-avatar-v4/allow-clothing.png`，由 v1 固定底稿 y≥823 的衣料色块生成，SHA-256 固定在合成模块中；旧保护蒙版不变。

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

像素世界风的原创 v10 / v11 个人头像可用于预览、项目保存、正式分享、GitHub Pages 和单文件 HTML 导出。Web 保存端核验资产来源、有效期与会话归属后内嵌图片，后续交付使用该项目副本，不依赖临时资产。未选择个人头像时使用模板默认角色。

生产启用像素头像后，使用合成肖像验证供应商访问、输出质量和用量。文件格式校验不能替代视觉验收。

## 确认内容 v4

基础作品使用 `GenerationBriefV4` 和 `DesignConfigV4`。`resume.compose.v5` 透传用户确认的 `resume-v3` 条目、事实和补充内容，图片使用稳定 ID。`artifact.qa.v4` 校验产物；图和 Web 都核对发布内容与确认内容一致。


透明人物层验收兼容近景肖像：主体覆盖率为 14%–97%，至少 5% 周界采样为透明背景，并检查画面中心保留主体。不再要求两个顶角都透明，帽子或头发可触及顶角；仍拒绝完全不透明、完全透明和只有零星透明像素的结果。已有 HTML 缺失透明层时不会自动补齐，需要重新生成或用有效透明资产重新导出。
