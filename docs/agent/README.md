# Python Agent

`apps/agent` 使用 FastAPI 管理进程生命周期和健康接口，worker 经 Node 私有协议领取任务，LangGraph 调用版本化 Skills 生成可编辑配置。无照片路径不调用图像服务。

## 结构与运行

| 路径（相对 `apps/agent`） | 职责 |
| --- | --- |
| `src/buildurprofile_agent/server.py` | FastAPI、checkpoint 和 worker 生命周期 |
| `src/buildurprofile_agent/worker.py` | 消费任务、心跳、取消与错误分类 |
| `src/buildurprofile_agent/graph.py` | LangGraph 节点、条件分支与 Skill 计划 |
| `src/buildurprofile_agent/graphs/resume_parse.py` | `resume-parse-v2` 至 `resume-parse-v7` 私有解析图，checkpoint 仅含任务元数据 |
| `src/buildurprofile_agent/contracts.py` | Python 边界数据模型 |
| `src/buildurprofile_agent/transport/node_api.py` | 带令牌和租约的 Node 客户端 |
| `src/buildurprofile_agent/skills/` | 注册表、评分、设计、内容组装、肖像和 QA |
| `src/buildurprofile_agent/providers/` | 外部图像 API 适配器 |
| `tests/` | 单测、黄金样例、模拟供应商和 Node HTTP 集成 |

本机 `npm run dev` 同时启动此服务；单独运行可使用 `npm run dev:agent` 或在已安装环境中执行 `python -m buildurprofile_agent.server`。令牌、环境文件加载及独立部署要求见[部署说明](../shared/deployment.md)，任务协议见[架构与协议](../shared/architecture.md)。

## Skill 扩展

生成图使用版本化的 `assessment.score`、`design.map`、`design.template`、`resume.compose`、`avatar.cyber`、`avatar.wibi`、`avatar.pixel` 和 `artifact.qa` Skills。`python-agent-v6` 按风格 ID 路由到 `avatar.cyber.v1` 或旧版 `avatar.wibi.v2`。简历格式化 Skill 仅获得文本模型能力，条目边界由 Web 校验并固化的来源计划固定，结果须经来源块校验。细节见[解析流程 v2](resume-anchored-formatting.md)。

简历解析由独立 Worker 通过有界长轮询领取。LangGraph 的 checkpoint 存在 Agent 专用 PostgreSQL 数据库，仅记录任务元数据，线程标识使用独立随机值。原 PDF、页面图像、提取文字、模型提示与结果均不进入 checkpoint 或日志。OCR 需用户主动选择，由 `pypdfium2` 渲染扫描页，再用本机 Tesseract 中英文语言包识别。缺组件、缺语言包、超时和无文字有独立错误码。文本模型由 Agent 环境配置；必须先满足模型与凭据的启动要求。缺少全部候选模型或对应 Key 可导致 Worker 启动失败，运行时兜底不能保证这种配置下仍产生草稿。配置见 [Agent 样例](../../apps/agent/.env.example)。

关闭 `RESUME_CANONICAL_ENABLED` 时，新任务使用 `resume-parse-v4`（PDF）和 `resume-parse-v5`（OCR），由 Web 复用旧规则划分条目。启用后新任务默认使用 v10/v11：Agent 提取含几何位置的 `resume-layout-v1`，Web 生成带来源技能类别线索的 `resume-structure-input-v2`，`resume.structure.v2` 让模型选择稳定的来源单元 ID，输出模块、条目分组和身份候选。Web 独立校验并回源编译 `resume-parse-plan-v3` 后，才保存最终私有快照；结构输入不会成为半成品快照。设置 `RESUME_SKILL_GROUPING_ENABLED=0` 可让新任务回到 v8/v9、结构输入 v1 和 `resume.structure.v1`；设置 `RESUME_SEMANTIC_ENABLED=0` 可让新 Canonical 任务回到规则规划的 v6/v7。旧任务继续使用原版本和原快照，不因新规划器上线而改写。

结构规划模型不生成身份值、偏移或丢弃理由。整单元选择快照内稳定的短 ID，原始来源映射仍由 Web 持有；模型提示中的几何最多保留一位小数，原始坐标不变。当普通单元内部混合多个模块时，`resume-structure-proposal-v2` 允许逐字引用其中片段，由服务端验证唯一精确命中并计算 Unicode 码点引用，不接受改写、归一化匹配、歧义命中或重叠，v1 整单元提案仍兼容。V2 的 `entries` 只含普通模块；基本信息条目由应用自动保留，模型只在 `identity` 提名允许的字段来源。作者页眉的联系方式与非必要元数据占位，正文联系人同样遮蔽联系值且不具备作者身份候选资格；姓名候选仅限作者区域。模型可拆分、合并来源单元并改变普通模块归属，不能把私有身份单元放进普通内容。遗漏正文自动进入需核对的其他内容；伪造或重复单元、非法身份来源等导致规则兜底。已识别标题以只读文字与坐标保留在模型上下文，标题、装饰和精确重叠副本仍由应用决定，不向模型授予删除正文的能力。身份值始终从通过校验的来源引用提取；明确姓名或联系方式冲突不会因模型省略候选而被自动公开。

结构 Skill 最多 60 秒，候选窗口使用 `min(剩余阶段时间, max(剩余阶段时间 / 剩余候选数, min(30秒, 阶段预算 / 2)))`。默认 60 秒且有三个候选时，首个窗口为 30 秒；单候选可使用全部阶段预算。失败即时切换，后续候选共用尚未消耗的阶段时间，不为每个候选各新增 30 秒。超过 24,000 个必要文字码点、5,000 个单元，或序列化提示与请求 Schema 合计 120,000 字符时返回 `INPUT_LIMIT`；在来源合同容量内保留完整原文并使用规则兜底，不截断后当作完整规划。模型不可用、超时、非法输出分别记录安全原因码；兜底计划的普通条目标记为需核对。v8-v11 的结构规划与全部格式化共用 120 秒，格式化只使用剩余预算；取消和租约丢失直接传播。`planning.method/reasonCode` 随最终 v3 计划固化，任务重试复用该计划，不重新采样边界。

来源合同与模型输入有独立容量限制：最终计划最多保留 5,000 个来源引用，每个引用精确物化为一个来源块；已核验的标题、装饰不占正文来源块。模型拆分超限时可尝试规则计划；若规则计划仍无法在该容量内完整保留来源，私有接口返回 `413 SOURCE_LIMIT`，Agent 以不可重试的 `PARSE_FAILED` 终止，并保留安全原因码 `SOURCE_LIMIT`。不截断原文、不扩大旧合同，也不将这类来源容量错误伪装为成功草稿或重复调用模型。

结构规划 Skills 共用 `resume_structure_v1` 请求配置；其 SiliconFlow 请求使用 `json_schema` 输出约束、`max_tokens=8192`、`temperature=0` 并关闭 thinking；请求 Schema 按本次输入枚举普通单元与各身份字段允许选择的 ID，避免把私有单元选入普通模块。该采样设置减少随机性，不保证语义正确或完全可复现。旧摘要格式化请求的 `json_object`、输出参数和默认候选预算不变。供应商输出约束不能替代本地校验：Python 提案检查、Web 精确回源、隐私隔离和最终来源覆盖验证仍是接受结果的依据。

Agent 按最终引用物化 `resume-source-v3`，`resume.format.v4` 只整理普通条目的标题和摘要，不改变最终模块。每批最多 8 条、12,000 个 Unicode 码点，最多并行 3 批；格式化模型不可用、校验失败或预算耗尽时，v8-v11 保留同分类的完整来源文字作为呈现内容并标记核对，不生成空 AI 建议卡。取消、租约失效和来源合同错误仍拒绝继续。旧 v6/v7 仍使用 `resume.format.v3`，v4/v5 使用各自旧格式化合同，旧流程的失败语义不变。结构核对标记在编辑器中独立提示，来源提取置信度不再冒充分类或拆条准确率。校园成果和奖项计数继续从所属条目的来源块提取，候选默认未勾选。Worker 在领取时声明支持的版本。

语义归类标准：独立奖项记录归荣誉奖项，项目成果中的获奖保留在项目条目；一次受雇或实习按雇主、角色和日期组织为工作条目，其内部子项目保留在该工作中，独立顶层项目才进入项目模块。校园经历也承载无偿志愿及社区服务。未知标题需结合正文归类，不能把空标题另造为经历条目。多栏按各栏从上到下理解，其他栏的标题不覆盖当前栏；无新标题的同栏跨页续文保留原条目与模块，全宽标题按几何范围判断作用区域。

独立个人荣誉或竞赛奖项即使写在专业技能区域也归荣誉奖项，语言能力考试与软件操作能力保留在专业技能。

v10/v11 以来源中的类别标签、同级小标题及续页关系约束技能条目：不同明确类别分别成条，同类工具留在同一条，未标注的短技能列表可保留一条。语言能力可独立作为技能，独立荣誉移入奖项；线索不把所有内容强制锁定在技能模块。Python 与 Web 都校验类别的来源覆盖和归属。如果提案来源合法但错误合并或拆分技能，只修复受影响的技能范围，保留其他模块的合法决策。候选链仍依次切换；全部失败后，如果有仅分组违规的来源合法提案，交 Web 局部修复，否则规则兜底沿用相同类别边界。格式化和完整来源回退均保留类别，类别标题优先取已固化来源，不能用总括标题重新合并。过长类别若无法在既有来源合同内保持单一条目，返回 `SOURCE_LIMIT`。旧 v8/v9 不采用这些新增约束。完全失去模型时，无可靠类别线索的泛类或混合内容仍按保守规则保留并标记核对，不能将来源完整视为语义分类已通过。

海外交换学期有学校、期间及学术课程或学分即可成为独立教育条目，不要求另授学位。校园经历按不同组织、角色与任职期间划分，同一职务内的活动归入该条目。模型对整单元的占用在所有条目间必须唯一；混合语义改用互不重叠的精确片段，不能重复选择整单元或同时整选与片段选取。

文本模型请求的 HTTP 等待与墙钟时间均有 90 秒上限，关闭 SDK 隐式重试。单次格式化操作的候选链共用 90 秒，并按剩余候选数分配等待预算（三个候选初始各约 30 秒，快速失败后未消耗的时间留给后续候选）；候选超时、接口错误或输出校验失败立即切换，不在同一候选上重复采样。压缩过长输出的修正请求仍计入同一候选预算。全部候选超时时保留 `PARSE_TIMEOUT`，由现有任务队列决定是否重试；取消与丢失租约直接取消在途调用，不启动备用候选。Agent 的代码与配置更新需重启进程后生效。

Canonical 摘要阶段以来源计划的普通模块归属为准：模型建议更改已确定模块时保留来源分类并标记需核对，不因此重跑整批；原本为 `other` 的条目仍遵循置信度与身份隔离规则。条目 ID、数量、字段类型和数字回源继续严格校验。候选的核对标记只在整批校验通过后应用，失败候选不污染最终草稿。

Canonical 身份识别在页眉或基本信息区域内先拆分同一行的已知字段，再以有效姓名或联系方式佐证未标注姓名的突出文字。年龄等元数据前缀不遮蔽后面的联系方式；字段间空白、竖线、逗号和分号保留在私有来源范围中，不计入字段值。电话支持 `(+86)` 等括号区号。基本信息和普通内容仍各自按来源引用处理，正文中的项目联系人不会用于作者身份；冲突或无效值保留待核对，不从 AI 摘要补填表单。

语义验收使用可提交的合成黄金样例 [`resume-semantic-acceptance.v1.json`](../../packages/contracts/fixtures/resume-semantic-acceptance.v1.json)，手工标注模块、同条归属、身份和普通内容中的身份隔离。常规测试验证编译边界、来源覆盖、旧任务兼容、超时和兜底；模型理解能力另用 `npm run test:resume-semantics -- --live` 验收，此命令会调用 `.env.agent` 中配置的文本供应商，不属于默认 CI。`--rules` 评估原规则基线，`--case CASE_ID` 可单独复查。报告只含样例 ID、失败维度、数量、规划方式及耗时，不打印原文、提示或模型输出。任务成功和来源提取置信度不能替代语义质量验收。

新增 Skill 时，在 `skills/` 实现并注册稳定 ID、版本、输入输出校验、能力、许可和超时，再由图节点显式授予所需能力。新增能力需加入 `KNOWN_CAPABILITIES` 并审查数据边界；不注入支付、数据库、任意 shell 或文件系统对象。外部下载的 `SKILL.md` 不作为可执行指令运行。

修改既有 Skill 合同或输出时，同步升级图与 Node 队列的工作流版本、合同及测试。TS 注册表用于浏览器，Python 图使用独立注册表；评分与映射通过共同黄金样例保证一致性。

## 图像供应商与风格资源

从 [Agent 样例](../../apps/agent/.env.example)准备根 `.env.agent`，或直接注入 Python 进程环境：

| 选项 | 配置与实现 |
| --- | --- |
| 默认 Cloudflare | `IMAGE_PROVIDER=cloudflare`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`；Token 需 Workers AI Read/Edit 权限 |
| 可选 OpenAI | `IMAGE_PROVIDER=openai`、`OPENAI_API_KEY`、可选 `OPENAI_IMAGE_MODEL`；模型可用性需独立验证 |

Cloudflare 适配器使用 `@cf/black-forest-labs/flux-2-klein-4b`，经 `httpx` 发送 multipart REST 请求；调用前把肖像和风格参考图等比缩到 480 像素长边。已安装 Cloudflare SDK，但此 multipart 请求不经 SDK。

首屏融合会在原图生成后尝试调用 Cloudflare AI 的 `bria/remove-background`，将原图另存为透明人物层。成图先发送给该第三方去背景模型；只从受限 HTTPS 主机下载结果，并按透明度与主体覆盖率验收。失败时保留原图，以设计化海报展示；预览编辑页会提示当前使用完整头像，Agent 日志只记录任务 ID 与 `CUTOUT_*` 错误码，不记录图片或供应商响应正文。透明人物层和原图分别存放在会话私有资产区，导出时都嵌入单文件 HTML。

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
