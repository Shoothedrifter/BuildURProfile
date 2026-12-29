# 架构与协议

## 页面与项目边界

Next.js App Router 按 `/upload`、`/editor/:resumeId`、`/style/:resumeId`、`/release/:projectId` 组织制作流程。页面切换用站内导航，弹窗与表单使用局部状态。第四步始终通过会话授权的项目详情接口加载，公开作品 `/share/:token` 只读取发布快照。见 [Web 路由和编辑行为](../web/README.md) 与[部署日志要求](deployment.md#公开作品地址与日志)。

## 模块所有权与数据流

```text
浏览器客户端（Next.js Client Components）：PDF 上传 → 十模块核对 → 固定模板选择
  ↓ 私有 PDF 上传与解析任务；确认后提交 resumeId/revision + 角色/templateId + 可选照片资产 ID
Next.js Route Handlers（apps/web/src/app/api & src/server）
  ├─ 会话 / CSRF / 解析与生成队列 / 私有 PDF 和资产（PostgreSQL via packages/storage）
  ├─ ↕ 服务令牌 + 有效任务租约（/_internal/agent/*）
  │    Python Agent（apps/agent）：简历解析图 → 硅基流动多模态模型；生成图 → 可选图像 API
  │      ↓ DesignConfig + 成图资产 ID
  └─ 预览与编辑 → 免费导出；或用户主动请求 → 核实支付 → 正式分享
```

| 模块 | 所有权与依赖 |
| --- | --- |
| `apps/web` | Next.js App Router 全栈应用；负责私有 PDF 上传与 Agent 草稿确认，历史作品和已入队任务保留兼容；服务端独占项目、支付、任务、会话与资产存储 |
| `apps/launcher` | 启动、联调、集成测试与容器化部署入口；协调 Next.js 服务与 Python Agent 生命周期 |
| `apps/agent` | 唯一生成任务消费者；独立 Python Skill 注册表；通过私有 HTTP 读写本任务，不访问支付卷 |
| `packages/contracts` | TypeScript 类型、Node 校验、版本化 JSON Schema 和跨语言黄金样例 |
| `packages/skills` | 浏览器注册表、TS 评分映射、公共风格目录与仅服务端可用的固定资源校验 |
| `packages/storage` | PostgreSQL 迁移、确认 brief 清洗、任务租约、重试取消和资产存储 |

所有作品集生成任务（含无照片作品）均经过 Python LangGraph 图执行。付款、分享和下载属于确定性服务端业务，不能作为 Agent 可调用的自由工具。

## 合同与图执行

新 Agent 简历使用 `GenerationBriefV4` / `DesignConfigV4`，其 `resume-v3.sections` 按用户确认顺序保存十模块条目，以及补充文字、命名链接和图片 ID。服务端按会话读取 `resumeId/revision` 对应草稿并重新投影；客户端不能自报新版本 content。Python 再做严格校验。兼容字段 `profile/projects/...` 从条目派生，作品渲染不重复展示兼容副本。

三个固定模板共用 `python-agent-v12` 及 `design.template.v2`、`resume.compose.v5`、`artifact.qa.v4`。新赛博头像和像素头像分别由 `python-agent-v13` 与 `python-agent-v11` 处理。Agent 领取任务时声明支持赛博头像 v2，服务端按任务的工作流版本返回配方，存量 v6 任务重试仍得到 v1 配方。版本化 Schema 位于 `packages/contracts/schema`，Python 模型位于 `apps/agent/src/buildurprofile_agent/contracts.py`。

基础作品依次校验输入、编排 Skills、映射固定模板、注入确认内容、质检并提交配置。赛博和像素肖像通过独立任务领取与交付。Skill 声明稳定 ID、版本、能力、输入输出和超时，执行器只授予当前节点所需能力。

简历上传后由独立队列与 `resume-parse-v9` LangGraph 工作流解析。Agent 将 PyMuPDF 整页图像与 pdfplumber 坐标文本一起发给多模态模型，在一个请求中提取十栏目、条目和呈现摘要。若本地检查发现请求超限，则按每批最多两页发送并在程序中整合。Web 入库时核对租约、原件元数据、草稿和来源块引用。原生块保留坐标，视觉摘录记录页码。解析或任一批次失败时，由用户显式重试。版本和配置见 [Agent 文档](../agent/README.md)。

十模块草稿经会话隔离持久化。用户在编辑页对照原 PDF 保存、排序、拆合和恢复历史，投影剥离来源及隐藏字段，按确认顺序输出 `resume-v3`。`needsReview` 只是核对提示。重解析候选独立于当前草稿，仅在 revision 相同时可应用。Web 保存来源块以兼容新旧草稿历史；`/blocks` 摘录接口保留，但编辑页已不再拉取来源块。原件、来源块、草稿与历史从上传起 30 天自动删除，可提前删除。浏览器解析入口已退役；当前新建只能提交 `resumeId/revision/templateId`，公开接口以 `410 LEGACY_GENERATION_RETIRED` 拒绝旧 `brief` / `answers` 请求。合法配置头像任务保留，任务可按 ID 查询和取消，退役版本的未完成任务在数据库升级时终止。

校园经历和荣誉奖项按条目保存 `presentationHighlights`，候选由解析自动识别。来源定位和未选中的候选留在私有草稿。公开 `resume-v3` 省略该字段时兼容旧展示，空数组表示已关闭高亮，有值时只包含核实通过的自动候选与旧草稿里用户确认过的成果；编辑页不提供手动管理入口，规则见 [Web 说明](../web/README.md)。

图状态与 checkpoint 可保存任务 ID、清洗后的 brief、评分、配置、Skill 版本、风格与资产 ID、QA 结果。不得保存 PDF 原文、`sourceRefs`、照片字节、密钥和支付数据。照片及风格参考图仅在外部图像请求期间读取。

修改 Skill 合同或输出时，同步升级图和队列中的工作流版本及对应 Schema/测试；拒绝版本不匹配的任务。TS 规则和 Python 规则通过 `packages/contracts/fixtures/agent-golden.v1.json` 与 `agent-golden.v2.json` 检查一致性。维护工具 `scripts/export-agent-schemas.py` 从 Python 模型刷新 Schema，执行后需审阅差异。

## 私有任务协议 v1

Agent 以有界长轮询领取生成与解析任务。PostgreSQL 在入队事务提交后发送通知，Web 监听队列事件并唤醒等待中的请求。等待最多 20 秒，每 10 秒补查一次队列来发现漏接通知、到期重试或过期租约。领取时通过 `FOR UPDATE SKIP LOCKED` 跳过其他事务持有的行锁。

前缀为 `/_internal/agent`（在 Next.js 中通过 `next.config.mjs` rewrites 映射到 `/api/_internal/agent/*` Route Handler），只接受 `Authorization: Bearer AGENT_SERVICE_TOKEN`，采用常数时间比较。服务令牌为 32–512 字符且不含空白；反向代理不得向公网转发此路径。

| 方法与相对路径 | 输入 / 输出 |
| --- | --- |
| `POST /lease` | `{workerId,waitMs?,supportsPixelClothingAvatar?,supportsCyberAvatarV2?}` → `204` 或任务：`id, leaseToken, workflowVersion, brief, config, portraitAssetId, styleId, outputAssetId` |
| `POST /heartbeat` | `{workerId}` → `{ok:true}`，更新 worker 就绪心跳 |
| `POST /tasks/:id/heartbeat` | `{leaseToken}` → `{ok,cancelRequested}`，续租并检查取消 |
| `GET /tasks/:id/output` | `x-agent-lease` → `{assetId,exists}`，查询可复用成图 |
| `GET /tasks/:id/portrait` | `x-agent-lease` → 原图字节及 MIME |
| `GET /tasks/:id/recipe` | `x-agent-lease` → 已校验风格配方、来源与参考图 |
| `POST /tasks/:id/output` | `x-agent-lease` + 图片字节 → `{assetId}` |
| `POST /tasks/:id/complete` | `{leaseToken,config}` → `{ok}` |
| `POST /tasks/:id/fail` | `{leaseToken,errorCode,retryable}` → `{ok}` |
| `POST /tasks/:id/ack-cancel` | `{leaseToken}` → `{ok}` |
| `POST /resume-tasks/lease` | `{workerId,waitMs?,supportedResumeWorkflows?}` → `204` 或解析任务及租约 |
| `GET /resume-tasks/:id/source` | `x-agent-lease` → 私有 PDF 字节 |
| `POST /resume-tasks/:id/complete` | `{leaseToken,source,draft,warnings}` → `{ok}`，来源采用 `resume-source-v4` |

除文件和图片传输外使用 JSON。解析队列只发放 `resume-parse-v9` 任务；显式声明其他版本的 Worker 领不到任务。生成队列只向声明 `supportsCyberAvatarV2: true` 的 Worker 发放赛博 v13 任务，像素头像任务则需要 `supportsPixelClothingAvatar: true`。任务读写校验有效租约，取消后的租约只可续租确认取消或提交取消回执。

## 可靠性与存储

任务具有会话所有者、幂等键、工作流版本、次数、状态、租约和退避时间。执行中每 15 秒续租。每次尝试使用独立 checkpoint 线程，写结果前核对租约。解析进入节点时更新阶段，百分比表示已完成进度。重试重新执行编排；头像可通过资产 ID 复用已写入的成图。

排队任务可立即取消，运行中任务标记取消并尽力终止外部请求。已发出的供应商调用可能计费，取消不承诺退款。限流和暂不可用有限重试，超时不自动重试以降低重复计费风险。

当前为单机 Compose，Web 业务和 Python checkpoint 使用同一 PostgreSQL 实例上的独立数据库及账号。原 PDF、照片和会话密钥仍保存在 Web 应用文件卷。多主机部署还需要共享私有资产、会话密钥及相应的清理协调。持久化与健康检查见[部署说明](deployment.md)。

## 简历图片与作品资产

补充图片上传保存在私有 `resume_images`，按真实格式与尺寸校验：PNG/JPEG/WebP、1–8000 像素、单张 5 MiB、每条 6 张、整份 24 张且合计 50 MiB。原 PDF、来源块、草稿与这批图片沿用上传起 30 天期限。取消未保存的图片或保存时移除原引用会释放对应图片；未保存上传的列表与删除接口（属主的 `GET /api/resumes/:id/images`、`DELETE /api/resumes/:id/images/:imageId`）保留，但核对页已不提供恢复入口；不在保存时批量清除另一编辑页面的未提交图片，且删除时再次拒绝已保存引用。孤立上传最迟随原简历到期清除。

生成入队在同一事务中复制已选图片到 `showcase_media` 并写 `generation_media`，生成 brief/config/checkpoint 通过 ID 引用补充图片。每份简历最多关联一个有效项目。首次成功生成创建项目并关联 `project_media`，再生成时只更新该项目的配置，沿用已有订单和发布权益。入队锁定简历并记录最新任务和项目版本，完成时核验简历版本、项目版本和任务归属。作品手动保存也核验项目版本。暖调马卡龙选择原图直出时，Web 在生成完成时将照片内嵌到作品配置。浏览器恢复成功任务时读取项目当前配置与权益。

作品图片按项目生命周期保留，删除原简历不影响作品。属主通过 `/api/showcase-media/:id` 预览；分享通过 `/api/shares/:token/media/:id` 读取，并校验令牌、付款、项目和快照引用。保存草稿时保留已发布快照引用的图片。更新发布在项目行锁下原地替换快照，保留 token，并按最新引用清理图片。长期链接的到期字段为空。撤销、历史链接到期、权益失效或删除项目后，页面和图片均拒绝访问。导出的单文件 HTML 内嵌作品图片，不依赖私有 PDF 路由。未形成项目的复制品最多保留 30 天；清理为有界批次，有效运行租约在到期边界完成前受保护，废弃排队任务到期转失败。项目删除或旧分享失效后，按引用关系释放无主作品图片。

像素头像任务使用基础作品配置和当前会话所属照片资产 ID。新任务按 `supportsPixelClothingAvatar` 能力领取 `python-agent-v11`。Agent 只将预处理后的一张照片和分类问题发送给 Cloudflare，识别结果和分布只用于本次合成，checkpoint 记录输出资产 ID 和配方版本。分层任务复用已有有效候选，有输出 ID 但已失效的任务直接提示过期。成图仍是任务资产，只有当前会话能读取。浏览器在内存中将选用的头像合入预览，并等待生成与图片加载完成后一起展示作品集。保存项目时可提交 `pixelAvatarAssetId`，服务端核对同会话、任务成功、v10 / v11 原创配方、像素风格和有效期，再将 PNG/WebP 内嵌进项目配置；客户端不能直接提交未经校验的像素头像 data URL。后续编辑仅可原样保留已保存头像、移除头像，或提供新的有效资产 ID。正式分享快照、GitHub Pages 和导出复用该项目副本，不受临时资产到期清理影响。单文件 HTML 导出可附带 `pixelAvatarAssetId`，下载时再次核对项目和头像的会话归属、任务完成状态、v10 / v11 原创配方、像素风格及资产有效期，再内嵌 PNG/WebP；未提供导出覆盖参数时使用项目已保存头像，未保存个人头像则使用默认角色。删除项目同时清除项目与分享中的内嵌副本。

三个固定模板作品集的原简历下载：生成完成后的 Web 交付阶段将原始 PDF 复制进项目配置 `publicResume`，供访客下载及离线 HTML 内嵌。该附件不进入生成任务或 Agent checkpoint，按项目生命周期保存，独立于私有解析源的 30 天保留期限。上传及生成页面披露整份原简历进入作品，不能把这份公开附件视为已选字段投影。
