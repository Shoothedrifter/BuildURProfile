# BuildURProfile 架构与技术栈

**代码快照**　`a929f5a`　·　2026 年 12 月 22 日　·　系统设计与工程实现

BuildURProfile 将 PDF 简历转换成可以编辑、分享和独立部署的交互式个人作品集。它把三个关键决定交给不同角色。模型负责理解简历，用户决定展示哪些内容，应用根据经过校验的数据渲染页面并管理发布权益。

> **阅读提示**　先读第 1、2 节了解系统边界，沿第 5 至 15 节追踪一份简历如何成为网站。排查任务、付费或数据公开问题时，可直接查阅第 11、14 和 16 节。所有图表都以 Mermaid 编写，HTML 版已内嵌矢量图。

## 01　项目定位与架构决策

**架构可以概括为一个模块化的 Next.js 全栈应用，加上独立运行的 Python 异步工作服务。** 简历、项目、支付和发布共享 Web 业务数据库。耗时的解析与生成由 Python 执行。两端通过私有 HTTP 协议协作，可分别打包和启动。

| 设计问题 | 当前选择 | 主要影响 |
|---|---|---|
| 如何组织代码 | Monorepo，npm Workspaces 管理公共包，uv 管理 Python | 应用、契约和测试能随一次变更共同演进 |
| 谁持有业务数据 | Web 统一处理会话、文件、任务、订单和权益 | Agent 只接触当前任务所需的数据 |
| 如何处理耗时操作 | PostgreSQL 持久化队列，Agent 主动领取 | 上传请求可以先返回任务 ID |
| 如何控制 AI 输出 | LangGraph、版本化 Skills 和严格数据模型 | 流程可追踪，页面结构由受控组件决定 |
| 如何交付作品 | 在线快照、单文件 HTML、GitHub Pages | 用户可以选择平台托管或独立持有作品 |

**平台与作品有不同的运行条件。** 平台需要 Web、Agent、数据库及持久化文件。已导出的作品可以作为独立 HTML 在浏览器中运行。GitHub Pages 部署的也是用户作品。

## 02　系统总览与服务边界

### 图 01　系统组件与数据流

```mermaid
flowchart TB
    U["浏览器 · React 编辑器与预览"] <-->|HTTPS| N["Nginx"]
    N <--> W["Next.js · 会话、任务、项目、支付与交付"]
    W --> B[("业务数据库")]
    W --> F[("私有文件卷")]
    W <-->|服务令牌与任务租约| A["Python Agent · LangGraph"]
    W <-->|支付核实| P["支付宝"]
    W --> G["GitHub Pages"]
    A --> C[("Checkpoint 数据库")]
    A --> L["硅基流动 · 简历理解"]
    A --> I["Cloudflare / OpenAI · 图像"]
```

读图时要区分两条通信路径。浏览器只向 Web 提交业务请求。Agent 主动向 Web 领取任务，并独立连接自己的 Checkpoint 数据库。数据库通知由 Web 监听。

| 层次 | 职责 | 主要技术 |
|---|---|---|
| 表现层 | PDF 上传、核对、编辑、模板选择、预览 | React、TypeScript、CSS、IndexedDB |
| 接入层 | HTTPS、反向代理、私有路由隔离 | Nginx |
| 业务服务层 | 会话、权限、任务、项目、支付、发布 | Next.js Route Handlers、Node.js |
| AI 执行层 | PDF 理解、图编排、头像合成、质检 | FastAPI、LangGraph、Pydantic |
| 持久化层 | 业务数据、文件、任务与图状态 | PostgreSQL、文件卷 |
| 外部服务 | 多模态推理、图像、收款、托管 | SiliconFlow、Cloudflare、OpenAI、支付宝、GitHub |

## 03　仓库与模块职责

| 目录 | 主要内容 | 关键入口 |
|---|---|---|
| `apps/web` | 页面、客户端、API 与核心业务 | `src/app/`、`src/server/`、`src/components/` |
| `apps/agent` | Python Agent、模型适配、图工作流 | `src/buildurprofile_agent/server.py`、`worker.py`、`graph.py` |
| `apps/launcher` | 本地联调、环境隔离、生产启动、集成测试 | `src/dev.mjs`、`src/index.mjs`、`src/web-env.mjs` |
| `packages/contracts` | 类型、运行时校验、JSON Schema、黄金样例 | `src/`、`schema/`、`fixtures/` |
| `packages/skills` | TS 技能注册、模板映射、历史评分、资源检查 | `registry.ts`、`mapping.ts`、`resources/` |
| `packages/storage` | 数据库封装、迁移、租约、简历和作品资产 | `src/database.mjs`、`migrations/`、`resumes/`、`generation/` |
| `scripts` | 导出构建、迁移、Schema 同步、图像资源准备 | `build-export.mjs`、`postgresql.mjs`、`export-agent-schemas.py` |
| `deploy`、`docs` | 数据库初始化、部署说明、协议和模块文档 | `deploy/postgres/`、`docs/README.md` |
| `.github/workflows` | 自动安装、构建、测试和镜像检查 | `ci.yml` |

Launcher 负责启动和协调服务。开发环境下它同时拉起 Web 与 Agent，生产环境中两者由 Compose 分别运行。业务 API 的实现位于 Web。

## 04　技术栈与版本清单

下表摘自根目录 `package.json`、Agent 的 `pyproject.toml`、Dockerfile 和 Compose。版本表示声明范围或镜像主版本，精确安装结果由 `package-lock.json` 和 `uv.lock` 锁定。

### 应用与构建

| 技术 | 声明版本 | 用途 |
|---|---|---|
| Node.js / JavaScript ESM | ≥22.12，镜像 24 | 服务端运行时、进程编排、SQL 访问 |
| TypeScript | ^7.0.2 | 组件、数据类型、客户端业务和类型检查 |
| Next.js | ^16.4.5 | App Router、全栈路由与生产应用 |
| React / React DOM | ^19.3.1 | 组件、Hooks、交互和独立作品渲染 |
| Tailwind CSS / PostCSS | 4.x / ^8.5.32 | 样式工具与 CSS 构建 |
| HTML、原生 CSS、浏览器 API | 平台能力 | 模板动画、响应式布局、文件、音频、Fetch |
| pdfjs-dist | ^6.4.299 | 浏览器 PDF 上传预检查 |
| IndexedDB | 浏览器内置 | 编辑器本地草稿恢复 |
| pg | ^8.23.1 | PostgreSQL 驱动及原生 SQL |
| alipay-sdk | ^4.14.0 | 支付请求、通知验签、签名查单 |
| image-size / subset-font | ^2.0.4 / ^2.9.0 | 图片尺寸检查、像素字体子集 |
| Webpack / Vite | 构建工具 | 分别构建 Next.js 应用和独立的作品脚本 |

### Python 与 AI

| 技术 | 声明版本 | 用途 |
|---|---|---|
| Python / asyncio | ≥3.11，镜像 3.12 | 并发工作循环与异步请求 |
| FastAPI / Uvicorn | ≥0.115 至 <1 / ≥0.34 至 <1 | ASGI 服务、生命周期、健康检查 |
| LangGraph | ≥1.0 至 <2 | 状态图和节点编排 |
| Pydantic | ≥2.10 至 <3 | 输入输出校验和 Schema |
| HTTPX，含 SOCKS | ≥0.28 至 <1 | 异步 HTTP、内部协议、外部推理请求 |
| OpenAI SDK / Cloudflare SDK | ≥2 至 <4 / ≥5 至 <7 | 模型与图像供应商适配 |
| PyMuPDF / pdfplumber | ≥1.26 至 <2 / ≥0.11 至 <1 | 整页渲染、坐标文本提取 |
| Pillow | ≥11 至 <13 | 图片预处理、裁剪和图层合成 |
| Psycopg / langgraph-checkpoint-postgres | ≥3.2 至 <4 / ≥3 至 <4 | 异步连接池和图状态持久化 |

### 数据、运维与测试

| 类别 | 采用技术 |
|---|---|
| 数据库 | PostgreSQL 17、事务、行锁、通知、BYTEA、数据库迁移 |
| 资源 | 文件系统、Docker Volume、项目媒体、浏览器 IndexedDB |
| 依赖与环境 | npm Workspaces、npm ci、uv 0.11.x、Python 虚拟环境 |
| 部署 | Docker、Docker Compose、宿主机 Nginx、可选 FRP |
| 测试 | Vitest、Testing Library、jsdom、Node Test Runner、Pytest、pytest-asyncio |
| 持续集成 | Git、GitHub Actions、PostgreSQL 测试服务、双镜像构建 |

## 05　前端与用户制作流程

### 图 02　页面导航与前端数据依赖

```mermaid
flowchart TB
    H["首页"] --> U["上传 PDF"] --> E["核对简历"]
    E --> S["选择模板"] --> P["预览和编辑作品"]
    E <--> D[("IndexedDB · 本地恢复")]
    E <--> R["简历 API · 服务端版本"]
    P --> V["ShowcasePage"]
    P --> X["导出或申请发布"]
    X --> T["支付返回与权益核实"]
```

| 路由 | 使用场景 | 主要组件或职责 |
|---|---|---|
| `/` | 产品入口 | LaunchPage |
| `/upload` | 上传与解析进度 | ResumeUpload |
| `/editor/[resumeId]` | 对照原件、修改和保存 | AgentEditor |
| `/style/[resumeId]` | 选择固定模板 | BuilderExperience |
| `/preview` | 查看作品和继续编辑 | ShowcasePage、EditorPanel |
| `/payment/return` | 收银台返回 | 读取服务端支付结果 |

`BuilderExperience` 协调制作过程，`BuilderChrome` 提供公共界面。组件通过 React Hooks 管理交互状态。StrictMode 下状态更新函数可能被重复调用，撤销记录和 ref 写入等副作用应放在事件处理函数中。

客户端逻辑集中于 `apps/web/src/lib/`。其中 `resumeApi.ts`、`generationApi.ts`、`paymentApi.ts` 和 `sessionApi.ts` 封装通信。`resumeEdit.ts`、`resumeAutosave.ts` 和 `resumeLocalDraft.ts` 分别负责编辑操作、自动保存与本地恢复。服务器用 revision 判断用户保存时的草稿是否仍为当前版本。

## 06　Web 后端与接口分发

### 图 03　请求从入口到业务模块

```mermaid
flowchart TB
    R["App Router · /api/[[...slug]]"] --> A["runtime.mjs · 请求适配"]
    A --> B["http.mjs · 分发与访问控制"]
    B --> C["resumes / generations"]
    B --> D["service.mjs · 项目与权益"]
    B --> E["internal-agent 系列接口"]
    B --> G["github-pages.mjs"]
    C --> S["packages/storage"]
    E --> S
    D --> S
    D --> P["gateway.mjs · 支付宝"]
    S --> DB[("PostgreSQL")]
```

API 入口使用 Node.js Runtime。统一路由接收 GET、HEAD、POST、PUT、PATCH 和 DELETE 请求，再交给业务处理函数。项目使用 `pg` 和自定义 SQL 封装实现数据访问。

| 接口组 | 代表路径 | 责任 |
|---|---|---|
| 会话与配置 | `/api/session`、`/api/config`、`/api/offer` | 建立会话、返回公开配置和功能开关 |
| 简历 | `/api/resumes/upload`、`/api/resumes/parse`、`/api/resumes/:id` | 文件、任务、草稿与历史 |
| 生成 | `/api/generations` | 创建任务、查询状态与取消 |
| 项目 | `/api/projects`、`/api/projects/restore` | 保存、列出、恢复项目 |
| 支付 | `/api/payment/notify` | 接收签名通知 |
| 分享 | `/api/shares/:token` | 访问已发布快照 |
| 导出 | `/api/projects/:id/export`、`/api/downloads/:token` | 签发并核验下载 |
| GitHub | `/api/github-pages/callback` | 处理 OAuth 授权 |
| 内部服务 | `/_internal/agent/*` | 任务领取、续租、资产与结果提交 |
| 健康状态 | `/healthz`、`/readyz` | 区分存活与就绪 |

## 07　Agent 工作流与模型接入

### 图 04　两个异步消费者与四类工作流

```mermaid
flowchart TB
    S["FastAPI 生命周期"] --> R["resume_worker_loop"]
    S --> W["worker_loop"]
    R --> P["解析图 · v9"]
    W --> B["基础作品 · v12"]
    W --> C["赛博头像 · v6"]
    W --> X["像素头像 · v11"]
    P --> L["多模态模型"]
    B --> K["模板与内容 Skills"]
    C --> I["图像供应商"]
    X --> V["视觉分类与图层合成"]
```

FastAPI 启动时建立异步数据库连接池和 `AsyncPostgresSaver`，同时启动两个 Worker 循环。每轮执行先检查任务版本。任务由受限的图节点执行，只有当前节点需要的能力会授予对应 Skill。

| 工作流 | 用途 | 执行结果 |
|---|---|---|
| `resume-parse-v9` | 联合理解 PDF 图像与文字 | 来源信息、十栏目草稿、警示 |
| `python-agent-v12` | 三套模板共用的基础作品生成 | 校验后的 DesignConfig |
| `python-agent-v6` | 赛博个人头像 | 输出资产 ID |
| `python-agent-v11` | 个人像素角色 | 原创图层合成结果的资产 ID |

### 供应商与模型默认值

| 供应商 | 默认值或接口 | 作用 |
|---|---|---|
| 硅基流动 | `deepseek-ai/DeepSeek-V4.1-Flash` | PDF 联合解析和文本处理 |
| Cloudflare | `@cf/black-forest-labs/flux-2-klein-4b` | 生成图像 |
| Cloudflare | `bria/remove-background` | 人像背景移除 |
| Cloudflare | `@cf/cloudflare/clef` | 识别可见造型属性 |
| OpenAI | 可配置图像适配器 | 通过 IMAGE_PROVIDER 切换图像服务 |

以上是代码默认值。模型名称、超时及部分功能可以通过环境变量调整。某个供应商存在于代码中，不能据此推断某次实际请求调用了它。

## 08　PDF 联合解析与人工核对

### 图 05　多模态输入与超限分批

```mermaid
flowchart TB
    U["上传 1–6 页 PDF"] --> F["检查文件与来源"]
    F --> A["PyMuPDF · 整页图像"]
    F --> B["pdfplumber · 带坐标文本"]
    A --> Q{"发送前检查是否超限"}
    B --> Q
    Q -->|未超限| M["整份联合推理"]
    Q -->|超限| N["每批最多两页"]
    N --> J["程序整合各批结果"]
    M --> V["校验结构与证据"]
    J --> V
    V --> E["保存草稿，用户对照原件核对"]
```

浏览器通过 PDF.js 做预检查，Web 保存私有文件并创建解析任务。Agent 从内部接口读取 PDF。图像保留分栏、视觉顺序和表格结构，坐标文本辅助原文定位。扫描件由视觉模型读取，本流程没有单独的 OCR 服务。

| 节点 | 进入阶段时进度 | 关键操作 |
|---|---|---|
| `validate_source` | 0% | 检查来源文件和任务 |
| `prepare_pages` | 10% | 准备整页图和原生文本块 |
| `parse_resume` | 35% | 调用模型，必要时分批整合 |
| `verify_evidence` | 90% | 验证证据关联和结构，再向 Web 提交 |

默认模型使用 high 思考强度，单次请求默认超时为 180 秒。任一批次失败后由用户显式重试。原生文本块保留坐标，视觉摘录记录页码。只有任务完成并通过服务端校验后，草稿才可进入核对流程。

### 十栏目与可见性

| 编号 | 栏目 | 编号 | 栏目 |
|---|---|---|---|
| 01 | 基本信息 | 06 | 项目经历 |
| 02 | 求职意向 | 07 | 荣誉奖项 |
| 03 | 自我评价 | 08 | 校园经历 |
| 04 | 教育背景 | 09 | 专业技能 |
| 05 | 实习/工作经历 | 10 | 其他内容 |

首次成功解析时，有条目的普通模块默认展示，空模块默认隐藏。显示一个模块会纳入它的全部条目。姓名与联系方式独立设置，姓名必填，邮箱与电话至少保留一项。低置信度标记提醒用户核对，用户仍可隐藏内容或继续生成。

用户可排序、拆合条目、添加图片和链接、恢复历史或申请重解析。重解析先产生独立候选。应用候选时会比较 revision，防止覆盖后续编辑。

## 09　作品生成与模板渲染

### 图 06　确认内容如何变成网页

```mermaid
flowchart TB
    D["已保存草稿与 revision"] --> W["Web 重新提取确认内容"]
    T["用户角色和 templateId"] --> W
    W --> B["GenerationBriefV4"]
    B --> G["校验 → 规划 → 模板映射 → 编排 → 质检"]
    G --> C["DesignConfigV4"]
    C --> S["ShowcasePage"]
    S --> A["赛博科技"]
    S --> P["像素世界风"]
    S --> M["暖调马卡龙"]
```

页面由已注册的 React 组件渲染。Agent 交付受校验的配置，能影响哪些内容和展示属性由数据契约决定。系统不接受模型任意提交的 HTML、CSS、JavaScript 或 React 程序。

基础图从 `validate` 和 `plan` 开始，随后依次执行三个核心技能。无照片作品也会经过完整图流程。模板映射和内容编排使用固定规则，执行图本身无需每次重新调用语言模型。

| 节点 | Skill | 工作内容 |
|---|---|---|
| map_design | `design.template.v2` | 根据显式模板 ID 映射设计配置 |
| compose | `resume.compose.v5` | 按用户确认的顺序组织展示内容 |
| qa | `artifact.qa.v4` | 检查作品输出是否符合合同 |

### 模板与交互组件

| 模板及入口 | 组件举例 | 交互重点 |
|---|---|---|
| 赛博科技 `cyber-creator-v1` · CyberCreatorPage | CyberEducationGallery、CyberGlassBackdrop、CyberSkillsDrum、CyberWorkTimeline | 玻璃背景、教育画廊、技能和经历时间线 |
| 像素世界风 `pixel-world-v1` · PixelWorldPage | PixelHero、PixelGazePortrait、PixelPointerTrail、PixelAwardArchive、PixelSkillToolbox | 像素角色、指针跟踪、音效、动画与像素字体 |
| 暖调马卡龙 `warm-macaron-v1` · WarmMacaronPage | WarmMacaronBackdrop、WarmMacaronSections、WarmMacaronModals | 独立分区、暖色背景、弹窗和原图展示 |

历史作品保留旧渲染器以及 Marquee、StackedCards 等兼容组件。新任务通过显式 templateId 选择模板，旧评分路径仅用于兼容。

## 10　个性化头像与作品资产

### 图 07　三种照片处理路径

```mermaid
flowchart TB
    O["用户主动提交照片"] --> F["Web 私有资产"]
    F --> C["赛博科技 · 独立头像任务"]
    F --> P["像素世界 · 独立头像任务"]
    F --> W["暖调马卡龙 · 原图直出"]
    C --> I["生成图像与背景处理"]
    P --> V["Cloudflare 识别造型属性"]
    V --> L["选择原创图层，Pillow 合成"]
    I --> A["验证头像资产"]
    L --> A
    A --> S["保存项目副本"]
    W --> S
```

**赛博科技**使用图像供应商生成符合模板风格的个人头像。**像素世界风**将人物外观识别为有限的属性选项，再通过原创素材与合成规则生成角色。**暖调马卡龙**可以直接使用原图，此路径无需调用图像供应商。

个人像素头像受 `PIXEL_AVATAR_ENABLED` 控制。未选择时使用默认原创角色，选择后会等待生成与加载完成再展示作品。保存时 Web 校验会话、任务成功状态、资产来源、版本和有效期。允许的 v10 / v11 原创成图可以内嵌到项目中，后续分享和下载使用已保存副本。

简历补充图片也有单独的生命周期。当前接受 PNG、JPEG 和 WebP，单张上限 5 MiB，每条最多 6 张，整份最多 24 张且合计不超过 50 MiB。入队时，选中的图片复制到作品媒体区，图工作流使用资产 ID 引用它们。

## 11　异步任务调度与故障恢复

### 图 08　从入队到提交的时序

```mermaid
sequenceDiagram
    participant U as 浏览器
    participant W as Web
    participant D as PostgreSQL
    participant A as Agent
    participant M as 模型服务
    A->>W: 长轮询领取任务
    U->>W: 上传后发起解析或生成
    W->>D: 事务写入任务
    D-->>W: 提交后通知
    W-->>U: 返回任务 ID
    W->>D: 锁定可领取的任务行
    D-->>W: 返回任务与租约
    W-->>A: 发放任务
    opt 节点需要外部模型
        A->>M: 调用配置的供应商
        M-->>A: 返回结果
    end
    loop 任务执行期间
        A->>W: 心跳续租与进度上报
        U->>W: 查询状态
        W-->>U: 返回进度
    end
    A->>W: 提交执行结果
    W->>D: 验证租约与版本并写入
    W-->>U: 后续查询返回草稿或项目
```

PostgreSQL 的任务表保存队列事实。入队事务提交后，`pg_notify` 唤醒正在等待的 Web 请求。Web 通过 `LISTEN` 接收通知，长轮询上限为 20 秒，每 10 秒补查队列。即使通知丢失，周期查询也能发现到期重试或租约过期的任务。

| 机制 | 解决的问题 |
|---|---|
| 幂等键 | 用户重复点击或网络重发时识别同一请求 |
| `FOR UPDATE SKIP LOCKED` | 多个消费者可跳过已被其他事务锁定的行 |
| Lease Token 与心跳 | 限定写回权限，执行期间通常每 15 秒续租 |
| Workflow Version | 只将任务发给支持对应能力的 Worker |
| revision 与最近任务校验 | 防止旧任务覆盖较新的简历或项目 |
| 有限重试与退避 | 处理限流和部分暂时不可用情况 |
| Checkpoint | 持久化本次执行需要的图状态，便于追踪阶段 |

### 图 09　任务状态简图

```mermaid
stateDiagram-v2
    direction LR
    [*] --> QUEUED
    QUEUED --> RUNNING: 领取
    QUEUED --> CANCELLED: 排队时取消
    RUNNING --> SUCCEEDED: 验证通过
    RUNNING --> FAILED: 失败
    RUNNING --> QUEUED: 允许重试
    RUNNING --> CANCELLED: 确认取消
```

排队时可以立即取消。执行中会先标记取消请求，再由 Agent 确认。已发送的供应商请求仍可能计费。解析失败需用户显式重试，生成任务只对指定错误做有限重试。每次尝试创建独立 Checkpoint 线程，可以复用仍有效的成图资产。

## 12　数据库与数据生命周期

### 图 10　数据库和文件访问边界

```mermaid
flowchart TB
    A["Python Agent"] <-->|受限 HTTP| W["Node.js Web"]
    subgraph PG["PostgreSQL 17 · 同一实例，独立账号"]
        C[("Checkpoint 库")]
        B[("业务库")]
    end
    A -->|Psycopg| C
    W -->|pg| B
    W --> F[("文件卷 · PDF、照片、会话密钥")]
```

Node.js 负责业务数据和迁移。Python 通过异步连接池保存图状态，数据库账号与 Web 分离。SQLite 的历史导入与校验脚本仍保留在仓库中。当前生产编排以 PostgreSQL 为主。

### 主要数据表

| 领域 | 数据表 | 内容 |
|---|---|---|
| 会话与元数据 | `sessions`、`session_cache_scopes`、`app_meta` | 匿名用户、缓存作用域与应用元数据 |
| 简历与来源 | `resume_files`、`resumes`、`resume_blocks`、`resume_images` | 原件元数据、草稿、来源证据及补充图片 |
| 编辑历史 | `resume_versions`、`resume_layout_snapshots`、`resume_deleted_items`、`resume_tombstones` | 历史、布局与删除记录 |
| 解析 | `resume_parse_tasks`、`resume_parse_requests`、`resume_reparse_candidates` | 任务、请求和待应用候选 |
| 生成 | `generations`、`worker_heartbeats`、`avatar_assets` | 作品与头像任务、工作服务心跳、资产 |
| 作品媒体 | `showcase_media`、`generation_media`、`project_media` | 二进制媒体及任务、项目关联 |
| 项目与支付 | `projects`、`orders`、`payment_events`、`entitlements` | 已保存作品、订单、事件、发布资格 |
| 发布交付 | `shares`、`downloads`、`deliveries`、`github_deployments` | 分享快照、下载凭证、交付和部署 |

### 图 11　核心业务关系

```mermaid
erDiagram
    SESSIONS ||--o{ RESUMES : owns
    SESSIONS ||--o{ PROJECTS : owns
    RESUMES ||--o{ RESUME_VERSIONS : records
    RESUMES ||--o{ RESUME_PARSE_TASKS : starts
    RESUMES o|--o| PROJECTS : active
    PROJECTS ||--o{ ORDERS : has
    ORDERS ||--o{ PAYMENT_EVENTS : receives
    PROJECTS ||--o| ENTITLEMENTS : grants
    PROJECTS ||--o{ SHARES : publishes
    PROJECTS ||--o{ GITHUB_DEPLOYMENTS : deploys
```

图中表达业务关系，省略历史记录和数据库实现细节。同一简历最多关联一个有效项目。再次生成时更新该项目，保留已有订单和权益。原简历过期后，项目还可以独立存在。

| 数据 | 保留与清理方式 |
|---|---|
| 私有原件、来源块、草稿、补充图片 | 自上传起 30 天，可提前删除 |
| 编辑历史 | 保留近期 10 版，随简历到期 |
| 项目媒体和已保存头像 | 由项目及已发布快照的引用决定 |
| 原始 PDF 的公开附件副本 | 已写入作品后跟随该作品和交付副本，详见第 16 节 |
| 在线分享 | 服务端校验权益、令牌、撤销与到期状态 |
| 图状态 | 仅保存工作流执行所需字段，敏感原始材料排除在外 |

## 13　跨语言数据契约

### 图 12　从原始文件到可交付的配置

```mermaid
flowchart TB
    F["原始 PDF"] --> S["ResumeSource · 来源证据"]
    S --> D["ResumeDraft · 可编辑草稿"]
    D -->|用户确认与服务端筛选| R["resume-v3 · 展示内容"]
    R --> B["GenerationBriefV4 · 生成输入"]
    B --> G["LangGraph"]
    G --> C["DesignConfigV4 · 展示配置"]
    C --> V["ShowcasePage · React 渲染"]
```

新任务提交已保存的 `resumeId`、`revision`、角色、明确的 `templateId`、幂等键和可选肖像参数。Web 按会话读取相应版本，在服务端重新生成展示数据。旧版直接提交 brief 或 answers 的创建路径已退役。

| 契约机制 | 负责范围 |
|---|---|
| TypeScript | 开发阶段约束组件和客户端数据类型 |
| JavaScript 运行时校验 | 校验请求、展示配置和可交付数据 |
| Pydantic | 严格校验 Python 输入输出 |
| JSON Schema | 固化版本化接口结构，供跨语言审阅和验证 |
| Golden Fixtures | 用相同样例验证 TS 与 Python 规则的一致性 |

Python 模型定义在 `contracts.py`，维护脚本 `scripts/export-agent-schemas.py` 可刷新 Schema。修改 Skill 合同或输出时，需要同步工作流版本、队列支持范围、Schema 与测试，避免存量任务混用新规则。

## 14　支付与项目权益

生成、编辑、预览与单文件 HTML 导出免费。正式分享和 GitHub Pages 使用同一项目的付费资格。支付文档记录的暂定价格为每项目 2.99 元，实际价格取决于运行配置。

### 图 13　订单核实与权益发放

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as Web
    participant D as 业务库
    participant A as 支付宝
    U->>W: 请求正式发布
    W->>D: 检查项目归属与权益
    alt 有效权益
        W-->>U: 允许发布
    else 需要购买
        W->>D: 创建或获取待支付订单
        W-->>U: 返回网页支付请求
        U->>A: 进入收银台并付款
        A->>W: 签名异步通知
        opt 通知尚未确认
            W->>A: 主动查单
            A-->>W: 签名查单结果
        end
        W->>W: 验签并核对订单、金额与商户
        W->>D: 验证成功后记录事件并授予权益
        U->>W: 查询项目状态
        W-->>U: 返回当前权益
    end
```

`gateway.mjs` 封装 `alipay.trade.page.pay` 和 `alipay.trade.query`。支付通知会进行签名校验，主动查单开启响应验签。浏览器从支付页面返回时只触发状态核实。服务器确认可信支付事实后，才会更新订单与权益。

发布权限归属于项目。项目重新生成可以沿用已获得的权益，新项目独立计费。已购买项目支持签发带 HMAC 签名的恢复 ID，恢复接口限制尝试频率。

## 15　三种作品交付方式

| 方式 | 资格 | 实际交付内容 | 后续更新 |
|---|---|---|---|
| 在线分享 | 有效付费权益 | 带令牌的服务端作品快照 | 主动更新发布可沿用原链接，也可撤销 |
| 单文件 HTML | 项目所属会话，免费 | 内嵌渲染脚本、样式、配置和资源的文件 | 重新导出得到新副本 |
| GitHub Pages | 有效付费权益和 GitHub 授权 | 用户仓库中的静态网站 | 再次部署并检查对应提交 |

### 图 14　单文件 HTML 构建

```mermaid
flowchart TB
    R["ShowcasePage 与 export-entry.tsx"] --> V["Vite · IIFE 脚本"]
    V --> H["buildStaticHtml"]
    C["DesignConfig 与模板样式"] --> H
    A["图片、头像与适用的字体子集"] --> H
    H --> F["独立 HTML"]
    F --> D["浏览器本地打开"]
    F --> G["作为 index.html 部署"]
```

`scripts/build-export.mjs` 预先生成独立的 React 渲染脚本。下载时，Web 校验作品和附件归属，读取项目资源，将 CSS、JSON、脚本、图片及所需字体写入同一个 HTML。页面打开时通过 React DOM 渲染相同的 ShowcasePage。当前交付入口直接提供单文件 HTML，旧 ZIP 辅助函数没有接入此下载流程。

### 图 15　GitHub Pages 发布与确认

```mermaid
flowchart TB
    A["核对项目权益与版本"] --> B["OAuth 授权"]
    B --> C["准备用户仓库"]
    C --> D["写入 .nojekyll 和 index.html"]
    D --> E["记录提交 SHA 并检查 Pages"]
    E --> F{"构建和部署状态"}
    F -->|处理中| G["延后查询"]
    G --> E
    F -->|匹配并成功| H["返回站点链接"]
    F -->|失败| I["记录可诊断的失败状态"]
```

服务端通过 GitHub REST API 操作仓库、Contents、Pages 和 Deployments。写入完成只是流程中的一步。还需核对相应提交的构建或部署结果，才可向用户报告发布成功。

## 16　权限、隐私与公开范围

> **发布前请单独检查原 PDF。** 当前三个固定模板在原件有效、可读取且配置尚未携带附件等条件满足时，Web 会将原 PDF 写入作品的 `publicResume`。隐藏经历或联系方式只影响结构化页面正文，原 PDF 仍可能包含这些内容。删除私有原件也无法撤回已经发送、下载或部署的副本。

该逻辑可在 `packages/storage/src/generation/public-resume.mjs` 的 `attachOriginalResume` 中核对。上传界面已提示作品会附上原简历，三个模板都提供相应下载入口。公开前应同时检查页面与附件。

| 边界 | 当前控制 |
|---|---|
| 浏览器与 Web | 匿名会话决定项目归属，写请求校验 CSRF |
| Web 与 Agent | 服务令牌验证调用者，任务租约限制可读写范围 |
| 私有 API 与公网 | Nginx 同时阻止内部路径和重写后的接口路径 |
| Web 与模型 | 上传及重解析会将整页图和必要文字传给外部解析服务 |
| 照片与模型 | 用户主动提交后按模板处理，暖调原图直出不发往图像供应商 |
| 数据与日志 | 仅记录任务标识、阶段、耗时、错误码及无内容的校验位置和计数 |
| 公开分享 | 令牌、项目、快照引用、权益、撤销及到期状态共同决定访问权 |
| 密钥 | 分环境注入，Launcher 过滤 Agent 专用密钥，生产与沙箱分离 |

解析图 Checkpoint 保存任务、文件标识、阶段及版本。生成图可保存经确认的展示字段、技能版本、资产 ID 与 QA 状态。PDF 原文、来源片段、照片字节、密钥和支付数据均应排除在 Checkpoint 之外。公开附件在 Web 交付路径处理。

## 17　部署拓扑与运维

### 图 16　单机 Compose 部署

```mermaid
flowchart TB
    U["公网浏览器"] -->|HTTPS| N["宿主机 Nginx"]
    N -->|127.0.0.1:8787| W
    subgraph D["Docker Compose"]
        W["web-api · Node.js 24"]
        A["agent · Python 3.12"]
        P[("PostgreSQL 17")]
        W <-->|私有 HTTP| A
        W -->|业务库| P
        A -->|Checkpoint 库| P
    end
    W --> X[("app_data")]
    P --> Y[("postgres_data")]
    A --> M["模型供应商"]
```

| 服务或入口 | 默认端口 | 说明 |
|---|---|---|
| Web 联调 | 5173 | `npm run dev` 同时拉起 Agent |
| Web 生产 | 8787 | `npm start` 启动 Web，完整生成还需 Agent |
| Agent | 8788 | 私有健康检查，生产 Compose 不向宿主机发布端口 |
| PostgreSQL | 5432 | 容器内部数据库通信 |
| 宿主机 Nginx | 80 / 443 | HTTP 与 HTTPS 入口 |

应用编排见 `compose.agent.yml`，仓库另含 `compose.yaml`。`compose.tunnel.yml` 仅用于可选 FRP 穿透。生产代理拒绝 `/_internal/agent/` 和 `/api/_internal/agent/`，同时保留支付宝 POST 通知及 GitHub OAuth 回调路径。

根目录的 `.env` 用于公共配置或 Compose 替换，`.env.api` 与 `.env.agent` 分别承载 Web 和 Agent 私有配置。备份范围应覆盖两个数据库及应用文件卷。扩展到多主机时，还需共享私有文件、会话密钥并协调清理任务。

## 18　测试与持续集成

### 图 17　持续集成检查范围

```mermaid
flowchart TB
    C["GitHub Actions"] --> I["安装 npm 和 uv 锁定依赖"]
    I --> B["类型检查与生产构建"]
    B --> F["Vitest · React 与前端逻辑"]
    B --> N["Node · 服务端、技能与协议"]
    B --> P["Pytest · Python Agent"]
    N --> G["跨语言样例与 PostgreSQL 集成检查"]
    P --> G
    F --> D["构建 Web 和 Agent 镜像"]
    G --> D
```

图中按检查对象分组，具体步骤顺序以 `.github/workflows/ci.yml` 为准。

| 命令 | 用途 |
|---|---|
| `npm test` | Vitest、React Testing Library、jsdom 组件与业务逻辑测试 |
| `npm run build` | TypeScript 无输出检查和 Next.js Webpack 构建 |
| `npm run test:payment` | Launcher 下的 Node 集成测试，包括支付、权限、任务和启动逻辑 |
| `npm run test:skills` | TypeScript 技能和映射规则 |
| `npm run test:contracts` | 跨语言数据契约相关测试 |
| `npm run test:agent` | Python 测试及 Web 内部 Agent 和生成协议 |
| `npm run db:migrate` | 应用数据库迁移 |
| `npm run db:import:sqlite`、`npm run db:verify:sqlite` | 历史 SQLite 导入和核对 |

最后两行是数据库维护操作。运行前应确认目标环境和备份。CI 构建与测试只能验证其覆盖的场景，真实付款、公网回调、实际部署和容量上限需要另外验收。

## 19　设计模式与代码中的落点

| 模式 | 在项目中如何使用 |
|---|---|
| 分层与模块化单体 | UI、API、业务服务和存储在同一 Web 应用内分工 |
| 生产者与消费者 | Web 创建任务，Python Worker 独立消费 |
| 状态机与工作流 | 任务有状态转换，LangGraph 描述每次尝试的节点顺序 |
| 策略与工厂 | templateId 选择渲染器，create_image_provider 选择供应商 |
| 适配器 | 统一外部图像、支付宝及 GitHub 接口的调用边界 |
| 注册表与能力控制 | Skill Registry 按稳定 ID 和版本查找技能，限制节点能力 |
| 数据传输对象与契约 | GenerationBrief、DesignConfig、Schema 和黄金样例 |
| 快照与乐观并发 | 发布内容可独立于编辑稿，revision 检测过期写入 |
| 租约与幂等 | 约束消费者写回权限，降低重复请求带来的副作用 |
| 事件通知与补查 | 数据库通知唤醒请求，补查覆盖漏接场景 |
| 人机协同 | 模型输出草稿，用户核对后才能按选择生成展示内容 |

## 20　工程评价与改进方向

当前设计把 AI 推理与业务授权分开。固定组件保障页面一致性，结构化契约约束模型输出。PostgreSQL 同时承担事务和任务队列，减少了单机部署所需的独立服务。需要关注的代价包括数据库负载集中、跨语言版本同步，以及文件和网站副本分散后带来的生命周期管理。

下表为分析建议，优先级依据影响范围和当前架构判断，尚未形成既定开发排期。

| 优先级 | 建议 | 可验证的结果 |
|---|---|---|
| P0 | 增加独立的原 PDF 公开授权，发布前预览附件 | 关闭授权的作品在分享、HTML 与 Pages 中均不含附件 |
| P1 | 将编辑流程、项目、支付与发布逻辑按业务拆分 | 每个模块可单独测试关键状态转换 |
| P1 | 自动检查工作流版本、导出 Schema 和黄金样例的一致性 | 版本或结构不匹配时 CI 能定位差异 |
| P1 | 统计排队时长、租约失效、模型耗时、失败率和费用 | 按工作流区分模型瓶颈和队列积压，无需记录简历正文 |
| P1 | 演练业务库、Checkpoint 库与文件卷的恢复 | 在隔离环境恢复并检查项目、资产与权限 |
| P2 | 约束图片、字体和 PDF 内嵌后的导出大小 | 对典型作品记录文件大小和首次打开耗时 |
| P2 | 清理退役路径并同步文档 | 明确旧评分、旧解析、SQLite 与 ZIP 代码的兼容范围 |
| P3 | 按实测需求扩展 Worker、共享存储或拆分数据库 | 先通过压测找到约束，再选择扩容手段 |

**版本差异。** 当前 Web 队列和 Python 客户端均设置为 `resume-parse-v9`。快照中的 `docs/shared/architecture.md` 私有任务协议段落仍有一处 v8 描述，本报告采用两端实现一致的版本。

## 21　项目介绍与技术要点

### 项目简介

BuildURProfile 是一个从 PDF 简历生成交互式个人作品集的 Web 平台。系统结合页面图像和坐标文本理解简历，用户核对后可选择三套固定模板，生成个人网站并按需定制头像。平台提供独立 HTML 导出、在线分享和 GitHub Pages 部署。

### 可用于技术答辩的五个问题

1. **模型如何理解复杂排版？** 用 PyMuPDF 保存视觉布局，用 pdfplumber 提供坐标文字，再联合推理并验证来源。
2. **为什么页面结构稳定？** 模型输出由版本化合同约束，React 模板控制布局和交互。
3. **耗时任务如何避免阻塞 Web？** Web 先入队返回任务 ID，Agent 通过长轮询、租约和心跳独立执行。
4. **如何避免重复生成覆盖编辑？** 幂等键识别重复请求，服务端在写回前核对租约、任务归属和 revision。
5. **作品如何脱离平台运行？** Vite 打包独立渲染脚本，服务端把配置、样式和资源写入 HTML，用户可本地打开或部署到 Pages。

## 22　结论与源码索引

系统的关键边界在于谁理解内容、谁确认内容、谁授权发布。Python 处理推理和工作流，用户决定展示内容，Web 保管业务数据并核实交付资格。三者以版本化数据契约衔接，最终作品可以独立交付。

### 按问题查阅仓库

以下路径均相对仓库根目录，便于在独立副本中保留定位信息。

| 关注点 | 源码或配置 |
|---|---|
| 依赖与启动 | `package.json`、`apps/agent/pyproject.toml`、`apps/launcher/src/dev.mjs` |
| API 入口 | `apps/web/src/app/api/[[...slug]]/route.ts`、`apps/web/src/server/http.mjs` |
| Agent 生命周期 | `apps/agent/src/buildurprofile_agent/server.py`、`worker.py` |
| 解析与生成图 | `apps/agent/src/buildurprofile_agent/resume_joint/workflow.py`、`graph.py` |
| 工作流版本 | `packages/storage/src/resumes/queue.mjs`、`apps/agent/src/buildurprofile_agent/transport/node_api.py` |
| 调度 | `packages/storage/src/generation/queue.mjs`、`apps/web/src/server/queue-notifications.mjs` |
| 作品与附件 | `apps/web/src/ShowcasePage.tsx`、`packages/storage/src/generation/public-resume.mjs` |
| 支付和发布 | `apps/web/src/server/service.mjs`、`gateway.mjs`、`github-pages.mjs` |
| 导出 | `scripts/build-export.mjs`、`apps/web/src/export-entry.tsx`、`apps/web/src/server/export.mjs` |
| 部署和测试 | `compose.agent.yml`、`docs/shared/deployment.md`、`.github/workflows/ci.yml` |

**验证范围**　本报告依据代码快照、依赖声明、迁移脚本和部署配置整理。未执行外部模型推理、真实支付、生产部署或并发压测。文中的设计评价和建议不代表已通过生产验收。
