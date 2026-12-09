export type SkillRuntime = "browser" | "api" | "worker";
export type SkillUsage = "preview" | "commercial";
export type SkillCapability = "readPortrait" | "storeOutput" | "outputExists" | "existingOutput" | "imageProvider" | "loadStyleRecipe";
export type SkillLicense = Readonly<{ id: string; commercialAllowed: boolean }>;
export type SkillDescriptor = Readonly<{
  id: string;
  version: string;
  runtime: readonly SkillRuntime[];
  capabilities: readonly SkillCapability[];
  timeoutMs: number;
  license: SkillLicense;
  validateInput: (input: unknown) => boolean;
  validateOutput: (output: unknown) => boolean;
  execute: (input: any, capabilities: any, execution: { signal: AbortSignal }) => unknown | Promise<unknown>;
}>;
export type SkillContext = Readonly<{
  runtime: SkillRuntime;
  usage?: SkillUsage;
  capabilities?: Readonly<Record<string, unknown>>;
}>;

const knownCapabilities = new Set<SkillCapability>([
  "readPortrait", "storeOutput", "outputExists", "existingOutput", "imageProvider", "loadStyleRecipe"
]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function metadata(definition: SkillDescriptor) {
  return { id: definition.id, version: definition.version, runtime: [...definition.runtime],
    capabilities: [...definition.capabilities], timeoutMs: definition.timeoutMs, license: { ...definition.license } };
}

/** Grants only a declared capability set to a skill and never forwards the caller context itself. */
export function createSkillRegistry() {
  const definitions = new Map<string, SkillDescriptor>();
  function prepare(id: string, input: unknown, context: SkillContext) {
    const definition = definitions.get(id);
    if (!definition) throw new Error(`未知 Skill：${id}`);
    if (!definition.runtime.includes(context.runtime)) throw new Error(`Skill ${id} 不能在 ${context.runtime} 运行。`);
    if (context.usage === "commercial" && !definition.license.commercialAllowed) {
      throw new Error(`Skill ${id} 只获准非商业预览；商业用途需要授权。`);
    }
    if (!definition.validateInput(input)) throw new Error(`Skill ${id} 输入无效。`);
    const provided = context.capabilities ?? {};
    if (Object.keys(provided).some((key) => !definition.capabilities.includes(key as SkillCapability))) {
      throw new Error(`Skill ${id} 收到未批准的能力。`);
    }
    const grants = Object.create(null) as Record<string, unknown>;
    for (const key of definition.capabilities) {
      const value = provided[key];
      if (key === "imageProvider" ? !isRecord(value) || typeof value.edit !== "function" : typeof value !== "function") {
        throw new Error(`Skill ${id} 缺少能力 ${key}。`);
      }
      grants[key] = value;
    }
    return { definition, grants: Object.freeze(grants) };
  }
  return {
    register(definition: SkillDescriptor): void {
      if (!/^[a-z][a-z0-9.-]+\.v\d+$/.test(definition.id) || !definition.version ||
          !definition.runtime.length || !Number.isSafeInteger(definition.timeoutMs) || definition.timeoutMs <= 0 ||
          definition.capabilities.some((capability) => !knownCapabilities.has(capability))) {
        throw new Error("Skill 合同无效或请求了未批准的能力。");
      }
      if (definitions.has(definition.id)) throw new Error(`Skill ${definition.id} 已注册。`);
      definitions.set(definition.id, definition);
    },
    describe(id: string) {
      const definition = definitions.get(id);
      if (!definition) throw new Error(`未知 Skill：${id}`);
      return metadata(definition);
    },
    list() { return [...definitions.values()].map(metadata); },
    runSync(id: string, input: unknown, context: SkillContext): any {
      const { definition, grants } = prepare(id, input, context);
      const started = performance.now();
      const output = definition.execute(input, grants, { signal: new AbortController().signal });
      if (isRecord(output) && typeof output.then === "function") throw new Error(`Skill ${id} 是异步 Skill，请使用 run。`);
      if (performance.now() - started > definition.timeoutMs) throw new Error(`Skill ${id} 执行超时。`);
      if (!definition.validateOutput(output)) throw new Error(`Skill ${id} 输出无效。`);
      return output;
    },
    async run(id: string, input: unknown, context: SkillContext): Promise<any> {
      const { definition, grants } = prepare(id, input, context);
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error(`Skill ${id} 执行超时。`)); controller.abort(); }, definition.timeoutMs);
      });
      try {
        const output = await Promise.race([
          Promise.resolve().then(() => definition.execute(input, grants, { signal: controller.signal })), timeout
        ]);
        if (!definition.validateOutput(output)) throw new Error(`Skill ${id} 输出无效。`);
        return output;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  };
}
