import type { JobRole } from './config.ts';

export type CurrentTemplateId = 'cyber-creator-v1' | 'pixel-world-v1' | 'warm-macaron-v1';
export type ResumeGenerationRequest = {
  resumeId: string;
  revision: number;
  role: JobRole;
  templateId: CurrentTemplateId;
  idempotencyKey: string;
  portraitAssetId?: null;
  styleId?: null;
  photoAssetId?: string | null;
};

class GenerationRequestError extends Error {
  status: number;
  errorCode: string;
  constructor(status: number, errorCode: string, message: string) {
    super(message); this.status = status; this.errorCode = errorCode;
  }
}

const keys = new Set(['resumeId', 'revision', 'role', 'templateId', 'idempotencyKey',
  'portraitAssetId', 'styleId', 'photoAssetId']);
const roles = new Set(['ui-ux-designer', 'frontend-creative-developer', 'brand-motion-copy']);
const templates = new Set(['cyber-creator-v1', 'pixel-world-v1', 'warm-macaron-v1']);
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);

/** Current public creation only. Historical task briefs keep their versioned validators. */
export function validateResumeGenerationRequest(input: unknown): ResumeGenerationRequest {
  const invalid = () => { throw new GenerationRequestError(400, 'INVALID_GENERATION_REQUEST', '简历生成请求无效。'); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const value = input as Record<string, unknown>;
  if (Object.hasOwn(value, 'brief') || Object.hasOwn(value, 'answers') ||
      (Object.hasOwn(value, 'resumeId') && value.templateId === undefined)) {
    throw new GenerationRequestError(410, 'LEGACY_GENERATION_RETIRED', '浏览器解析流程已停用，请重新进入上传简历流程。');
  }
  if (Object.keys(value).some(key => !keys.has(key)) || !identifier(value.resumeId) ||
      !Number.isSafeInteger(value.revision) || (value.revision as number) < 1 ||
      !roles.has(value.role as string) || !templates.has(value.templateId as string) ||
      !identifier(value.idempotencyKey)) return invalid();
  for (const key of ['portraitAssetId', 'styleId', 'photoAssetId']) {
    if (value[key] != null && !identifier(value[key])) return invalid();
  }
  if (value.photoAssetId && (value.templateId !== 'warm-macaron-v1' || value.portraitAssetId || value.styleId)) return invalid();
  // Generated portraits are separate config-avatar tasks after the base work.
  if (value.portraitAssetId || value.styleId) return invalid();
  return value as ResumeGenerationRequest;
}
