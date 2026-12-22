import { beforeEach, expect, it, vi } from "vitest";
import type { DesignConfig } from "../../../../packages/contracts/src/config";
import rawConfig from "../demo/config.json";
import { generationApi } from "./generationApi";
import fixture from '../../../../packages/contracts/fixtures/resume-draft.v1.json';
import { normalizeResumeDraft, projectConfirmedResumeV3 } from '../../../../packages/contracts/src/resume-draft';
import { templateToConfig } from '../../../../packages/skills/src/mapping';
const currentConfig = (templateId: 'cyber-creator-v1' | 'warm-macaron-v1') => ({
  ...templateToConfig(templateId, 'ui-ux-designer'), content: projectConfirmedResumeV3(normalizeResumeDraft(fixture))
});

beforeEach(() => {
  sessionStorage.clear();
  generationApi.clearSavedGeneration();
  vi.unstubAllGlobals();
});

it('rejects retired browser generation before uploading a photo or creating any task', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const retired = { role: 'frontend-creative-developer', answers: {}, content: rawConfig.content };
  await expect(generationApi.generatePortfolio(retired as never, { dataUrl: 'data:image/png;base64,c3ludGhldGlj' }))
    .rejects.toMatchObject({ status: 410, errorCode: 'LEGACY_GENERATION_RETIRED' });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('burp-avatar-task')).toBeNull();
});

it('rejects saved-resume preference requests before creating a task', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  await expect(generationApi.generatePortfolio({ resumeId: 'synthetic-resume', revision: 1,
    role: 'frontend-creative-developer', answers: {} } as never))
    .rejects.toMatchObject({ status: 410, errorCode: 'LEGACY_GENERATION_RETIRED' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("does not enqueue or retain a task after the user removes a pending portrait", async () => {
  let finishUpload!: (response: Response) => void;
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn((path: string) => {
    calls.push(path);
    if (path === "/api/session") return Promise.resolve(new Response(JSON.stringify({ csrfToken: "csrf" }), { status: 200 }));
    if (path === "/api/portraits") return new Promise<Response>((resolve) => { finishUpload = resolve; });
    throw new Error(`Unexpected request: ${path}`);
  }));
  const controller = new AbortController();
  const pending = generationApi.generateAvatar("data:image/png;base64,aGVsbG8=", rawConfig as DesignConfig, controller.signal);
  await vi.waitFor(() => expect(calls).toContain("/api/portraits"));
  controller.abort();
  finishUpload(new Response(JSON.stringify({ id: "portrait-id" }), { status: 201 }));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).not.toContain("/api/generations");
  expect(sessionStorage.getItem("burp-avatar-task")).toBeNull();
});

it("queues a no-photo portfolio through the generation API and restores its config", async () => {
  const calls: string[] = [];
  let submitted: Record<string, unknown> | undefined;
  const config = currentConfig("cyber-creator-v1");
  vi.stubGlobal("fetch", vi.fn(async (path: string, options?: RequestInit) => {
    calls.push(path);
    if (path === "/api/session") return new Response(JSON.stringify({ csrfToken: "csrf" }), { status: 200 });
    if (path === "/api/generations") {
      submitted = JSON.parse(options?.body as string) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "task-1", status: "QUEUED" }), { status: 201 });
    }
    if (path === "/api/generations/task-1") return Response.json({ status: "SUCCEEDED", config, projectId: "project-1" });
    if (path === "/api/projects/project-1") return Response.json({ id: "project-1", revision: 1, resumeId: "resume_synthetic", config, paid: false });
    throw new Error(`Unexpected request: ${path}`);
  }));
  const result = await generationApi.generatePortfolio({ resumeId: 'resume_synthetic', revision: 1,
    role: 'ui-ux-designer', templateId: 'cyber-creator-v1' });
  expect(result).toEqual({ config, projectId: "project-1", projectRevision: 1, projectPaid: false, resumeId: "resume_synthetic" });
  expect(submitted).toMatchObject({ resumeId: "resume_synthetic", revision: 1, role: "ui-ux-designer", templateId: "cyber-creator-v1",
    portraitAssetId: null });
  expect(submitted).not.toHaveProperty("styleId");
  expect(calls).not.toContain("/api/portraits");
  expect(sessionStorage.getItem("burp-avatar-task")).toBeNull();
  expect(await generationApi.resumeGeneration()).toBeNull();
});

it("does not upload a photo for a legacy AI portrait", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await expect(generationApi.generatePortfolio({ resumeId: "resume-id", revision: 1, role: "ui-ux-designer",
    templateId: "cyber-creator-v1" }, { dataUrl: "data:image/png;base64,aGVsbG8=" })).rejects.toThrow(/原图直出/);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("sends a macaron photo as a direct delivery field instead of a vendor portrait", async () => {
  const config = { ...currentConfig('warm-macaron-v1'), heroPhoto: { assetUrl: 'data:image/png;base64,aGVsbG8=', alt: '合成照片' } };
  let submitted: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (path: string, options?: RequestInit) => {
    if (path === "/api/session") return Response.json({ csrfToken: "csrf" });
    if (path === "/api/portraits") return Response.json({ id: "portrait-id" });
    if (path === "/api/generations") {
      submitted = JSON.parse(options?.body as string) as Record<string, unknown>;
      return Response.json({ id: "macaron-photo-task" });
    }
    if (path === "/api/generations/macaron-photo-task") return Response.json({ status: "SUCCEEDED", config, projectId: 'macaron-project' });
    if (path === '/api/projects/macaron-project') return Response.json({ id: 'macaron-project', revision: 1, resumeId: 'resume-id', config, paid: false });
    throw new Error(`Unexpected request: ${path}`);
  }));
  const result = await generationApi.generatePortfolio({ resumeId: "resume-id", revision: 2, role: "ui-ux-designer",
    templateId: "warm-macaron-v1" }, { dataUrl: "data:image/png;base64,aGVsbG8=" });
  expect(submitted).toMatchObject({ templateId: "warm-macaron-v1", photoAssetId: "portrait-id", portraitAssetId: null });
  expect(submitted).not.toHaveProperty("styleId");
  expect(result.config).toHaveProperty('heroPhoto', config.heroPhoto);
});

it("uses the persisted project config and revision instead of applying a temporary photo from the task", async () => {
  const heroPhoto = { assetUrl: "/api/portraits/portrait-id", alt: "合成用户的个人照片" };
  const config = currentConfig("warm-macaron-v1");
  const taskConfig = { ...config, heroPhoto };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/api/session") return Response.json({ csrfToken: "csrf" });
    if (path === "/api/generations") return Response.json({ id: "macaron-task" });
    if (path === "/api/generations/macaron-task") return Response.json({ status: "SUCCEEDED", config: taskConfig, projectId: "server-project" });
    if (path === "/api/projects/server-project") return Response.json({ id: "server-project", config, paid: false, revision: 2 });
    throw new Error(`Unexpected route: ${path}`);
  }));
  const result = await generationApi.generatePortfolio({ resumeId: "resume-id", revision: 1, role: "ui-ux-designer",
    templateId: "warm-macaron-v1" });
  expect(result.projectId).toBe("server-project");
  expect(result.projectRevision).toBe(2);
  expect(result.heroPhoto).toBeUndefined();
  expect(result.config).not.toHaveProperty("heroPhoto");
  expect(await generationApi.resumeGeneration()).toBeNull();
});

it("Pixel World uploads photo only on request and never replaces the base task pointer", async () => {
  sessionStorage.setItem("burp-avatar-task", "base-task");
  const config = { ...rawConfig, templateId: "pixel-world-v1", publicResume: {filename:"resume.pdf",dataUrl:"data:application/pdf;base64,JVBERi0xLjcK"} } as DesignConfig;
  const artwork = { assetUrl: "/api/hero-assets/asset-id", styleId: "pixel-halfbody-v1", alt: "个人像素头像" };
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    calls.push(path);
    if (path === "/api/session") return Response.json({ csrfToken: "csrf" });
    if (path === "/api/portraits") return Response.json({ id: "portrait-id" });
    if (path === "/api/generations") {
      const body = JSON.parse(init?.body as string);
      expect(body).toMatchObject({ config: { templateId: "pixel-world-v1" }, portraitAssetId: "portrait-id" });
      expect(body).not.toHaveProperty("styleId");
      expect(body.config).not.toHaveProperty("heroArtwork");
      expect(body.config).not.toHaveProperty("publicResume");
      return Response.json({ id: "pixel-task" });
    }
    if (path === "/api/generations/pixel-task") return Response.json({ status: "SUCCEEDED", config, heroArtwork: artwork });
    throw new Error(`Unexpected request: ${path}`);
  }));
  const result = await generationApi.generateAvatar("data:image/png;base64,AAAA", config, new AbortController().signal);
  expect(result).toEqual(artwork);
  expect(calls.filter(path => path !== "/api/session")).toEqual(["/api/portraits", "/api/generations", "/api/generations/pixel-task"]);
  expect(sessionStorage.getItem("burp-avatar-task")).toBe("base-task");
});

it("cancels a Pixel World task when the first status poll fails", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    calls.push(path);
    if (path === "/api/session") return Response.json({ csrfToken: "csrf" });
    if (path === "/api/portraits") return Response.json({ id: "portrait-id" });
    if (path === "/api/generations") return Response.json({ id: "pixel-offline" });
    if (path === "/api/generations/pixel-offline") return Response.json({ error: "结果暂不可用" }, { status: 502 });
    if (path === "/api/generations/pixel-offline/cancel") return Response.json({ status: "CANCELLED" });
    throw new Error(`Unexpected request: ${path}`);
  }));
  await expect(generationApi.generateAvatar("data:image/png;base64,AAAA", rawConfig as DesignConfig, new AbortController().signal))
    .rejects.toThrow("结果暂不可用");
  expect(calls.at(-1)).toBe("/api/generations/pixel-offline/cancel");
  expect(sessionStorage.getItem("burp-avatar-task")).toBeNull();
});

it("cancels a saved queued generation through the owner API", async () => {
  const calls: string[] = [];
  sessionStorage.setItem("burp-avatar-task", "task-queued");
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    calls.push(path);
    if (path === "/api/session") return new Response(JSON.stringify({ csrfToken: "csrf" }), { status: 200 });
    if (path === "/api/generations/task-queued/cancel") {
      return new Response(JSON.stringify({ status: "CANCELLED" }), { status: 200 });
    }
    throw new Error(`Unexpected request: ${path}`);
  }));
  expect(await generationApi.cancelSavedGeneration()).toEqual({ status: "CANCELLED" });
  expect(calls).toContain("/api/generations/task-queued/cancel");
  expect(sessionStorage.getItem("burp-avatar-task")).toBeNull();
});

it("cancels a task queued after the user changed input during the POST", async () => {
  const calls: string[] = [];
  let finishEnqueue!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((path: string) => {
    calls.push(path);
    if (path === "/api/session") return Promise.resolve(new Response(JSON.stringify({ csrfToken: "csrf" }), { status: 200 }));
    if (path === "/api/generations") return new Promise<Response>((resolve) => { finishEnqueue = resolve; });
    if (path === "/api/generations/task-late/cancel") {
      return Promise.resolve(new Response(JSON.stringify({ status: "CANCELLED" }), { status: 200 }));
    }
    throw new Error(`Unexpected request: ${path}`);
  }));
  const pending = generationApi.generatePortfolio({ resumeId: "resume_synthetic", revision: 1, role: "ui-ux-designer", templateId: "cyber-creator-v1" });
  await vi.waitFor(() => expect(calls).toContain("/api/generations"));
  generationApi.clearSavedGeneration();
  finishEnqueue(new Response(JSON.stringify({ id: "task-late", status: "QUEUED" }), { status: 201 }));
  await expect(pending).rejects.toThrow(/取消/);
  expect(calls).toContain("/api/generations/task-late/cancel");
});

it('submits only saved draft identity and restores its server-created project', async () => {
  const config = currentConfig("cyber-creator-v1");
  let submitted: Record<string,unknown> | undefined;
  vi.stubGlobal('fetch',vi.fn(async (path:string,options?:RequestInit)=>{
    if(path==='/api/session')return new Response(JSON.stringify({csrfToken:'csrf'}));
    if(path==='/api/generations'){submitted=JSON.parse(options?.body as string);return new Response(JSON.stringify({id:'v3-task'}));}
    if(path==='/api/generations/v3-task')return new Response(JSON.stringify({status:'SUCCEEDED',config,projectId:'server-project'}));
    if(path==='/api/projects/server-project')return new Response(JSON.stringify({id:'server-project',config,paid:false}));
    throw new Error('Unexpected route');
  }));
  const result=await generationApi.generatePortfolio({resumeId:'synthetic-resume',revision:4,role:'ui-ux-designer',templateId:'cyber-creator-v1'});
  expect(submitted).toMatchObject({resumeId:'synthetic-resume',revision:4});
  expect(submitted).not.toHaveProperty('brief');expect(submitted).not.toHaveProperty('content');
  expect(result.projectId).toBe('server-project');
  expect(await generationApi.resumeGeneration()).toBeNull();
});

it('restores the current saved project and drops the obsolete successful-task pointer', async () => {
  sessionStorage.setItem('burp-avatar-task','saved-task');
  const edited={...rawConfig,content:{...rawConfig.content,profile:{...rawConfig.content.profile,name:'已保存的新姓名'}}};
  vi.stubGlobal('fetch',vi.fn(async (path:string)=>{
    if(path==='/api/session')return new Response(JSON.stringify({csrfToken:'csrf'}));
    if(path==='/api/generations/saved-task')return new Response(JSON.stringify({status:'SUCCEEDED',config:rawConfig,projectId:'saved-project'}));
    if(path==='/api/projects/saved-project')return new Response(JSON.stringify({id:'saved-project',config:edited,paid:true}));
    throw new Error('Unexpected route');
  }));
  const result=await generationApi.resumeGeneration();
  expect(result?.config.content.profile.name).toBe('已保存的新姓名');
  expect(result).toMatchObject({projectId:'saved-project',projectPaid:true});
  expect(sessionStorage.getItem('burp-avatar-task')).toBeNull();
});

it('only clears the restored legacy task pointer when it still identifies that task', () => {
  sessionStorage.setItem('burp-avatar-task', 'new-task');
  generationApi.clearSavedGeneration('old-task');
  expect(sessionStorage.getItem('burp-avatar-task')).toBe('new-task');
  generationApi.clearSavedGeneration('new-task');
  expect(sessionStorage.getItem('burp-avatar-task')).toBeNull();
});

it.each([404, 410, 'missing-config'] as const)('forgets an unrecoverable saved task after %s', async status => {
  sessionStorage.setItem('burp-avatar-task', 'gone-task');
  vi.stubGlobal('fetch', vi.fn(async (path: string) => path === '/api/session' ? Response.json({ csrfToken: 'csrf' })
    : status === 'missing-config' ? Response.json({ status: 'SUCCEEDED' }) : Response.json({ error: '任务不可用' }, { status })));
  await expect(generationApi.resumeGeneration()).rejects.toThrow();
  expect(sessionStorage.getItem('burp-avatar-task')).toBeNull();
});

it('keeps retryable task failures and never clears a different task queued meanwhile', async () => {
  sessionStorage.setItem('burp-avatar-task', 'retry-task');
  vi.stubGlobal('fetch', vi.fn(async (path: string) => path === '/api/session' ? Response.json({ csrfToken: 'csrf' })
    : Response.json({ error: '暂时不可用' }, { status: 503 })));
  await expect(generationApi.resumeGeneration()).rejects.toThrow();
  expect(sessionStorage.getItem('burp-avatar-task')).toBe('retry-task');
  vi.stubGlobal('fetch', vi.fn(async () => {
    sessionStorage.setItem('burp-avatar-task', 'new-task');
    return Response.json({ error: '任务已删除' }, { status: 404 });
  }));
  await expect(generationApi.resumeGeneration()).rejects.toThrow();
  expect(sessionStorage.getItem('burp-avatar-task')).toBe('new-task');
});

it('restores a historical successful task without a project until first save', async () => {
  sessionStorage.setItem('burp-avatar-task', 'legacy-task');
  vi.stubGlobal('fetch', vi.fn(async (path: string) => path === '/api/session' ? Response.json({ csrfToken: 'csrf' })
    : Response.json({ status: 'SUCCEEDED', config: rawConfig })));
  expect(await generationApi.resumeGeneration()).toEqual({ config: rawConfig, restoredTaskId: 'legacy-task' });
  expect(sessionStorage.getItem('burp-avatar-task')).toBe('legacy-task');
});

it("restores only the task for the selected resume and leaves older pointers untouched", async () => {
  sessionStorage.setItem("burp-base-task:one", "first");
  sessionStorage.setItem("burp-base-task:two", "second");
  sessionStorage.setItem("burp-avatar-task", "legacy");
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/api/session") return Response.json({ csrfToken: "csrf" });
    if (path === "/api/generations/first") return Response.json({ status: "SUCCEEDED", config: rawConfig, projectId: "owned" });
    if (path === "/api/projects/owned") return Response.json({ id: "owned", revision: 2, config: rawConfig, resumeId: "one", paid: false });
    throw Error("Unexpected request: " + path);
  }));
  expect(await generationApi.resumeGeneration(undefined, "missing")).toBeNull();
  expect(await generationApi.resumeGeneration(undefined, "one")).toMatchObject({ projectId: "owned" });
  expect(generationApi.canResumeGeneration("one")).toBe(false);
  expect(generationApi.canResumeGeneration("two")).toBe(true);
  expect(sessionStorage.getItem("burp-avatar-task")).toBe("legacy");
});

it("leaves a recoverable pointer when the style route unmounts during polling", async () => {
  sessionStorage.setItem("burp-base-task:leaving", "in-flight");
  let resolve!: (response: Response) => void;
  const status = new Promise<Response>(done => { resolve = done; });
  vi.stubGlobal("fetch", vi.fn(async (path: string) =>
    path === "/api/session" ? Response.json({ csrfToken: "csrf" }) : status));
  const pending = generationApi.resumeGeneration(undefined, "leaving");
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/generations/in-flight", expect.anything()));
  generationApi.stopPolling("leaving");
  resolve(Response.json({ status: "SUCCEEDED", config: rawConfig, projectId: "project" }));
  await expect(pending).rejects.toThrow("已停止查询");
  expect(generationApi.canResumeGeneration("leaving")).toBe(true);
});
