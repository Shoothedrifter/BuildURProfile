import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeWebEnv } from './web-env.mjs';

// 模拟操作者按 AGENTS.md 允许的「注入进程环境」方式（shell 导出或根 .env）
// 提供的全部 Agent 专用变量，以及 web 进程正常需要的变量。
const sampleEnv = {
  PATH: '/usr/bin',
  NODE_ENV: 'development',
  AGENT_SERVICE_TOKEN: 'token-value',
  DATABASE_URL: 'web-url',
  AGENT_CHECKPOINT_DATABASE_URL: 'agent-url',
  POSTGRES_ADMIN_PASSWORD: 'docker-only',
  SERVER_HOST: '127.0.0.1',
  OPENAI_API_KEY: 'sk-1',
  OPENAI_IMAGE_MODEL: 'gpt-image-1',
  RESUME_TEXT_MODEL: 'primary',
  RESUME_TEXT_PROVIDER: 'siliconflow',
  RESUME_TEXT_FALLBACKS: 'siliconflow:primary,siliconflow:backup',
  RESUME_PDF_MODEL: 'joint',
  RESUME_PDF_TIMEOUT_SECONDS: '180',
  RESUME_PDF_REASONING_EFFORT: 'high',
  RESUME_PDF_TEXT_MODEL: 'pdf-text',
  RESUME_PDF_VISION_MODEL: 'pdf-vision',
  RESUME_PDF_JUDGE_MODEL: 'pdf-judge',
  CLOUDFLARE_PIXEL_VISION_MODEL: '@cf/test/vision',
  CLOUDFLARE_IMAGE_MODEL: '@cf/test/image',
  CLOUDFLARE_CUTOUT_MODEL: 'test/cutout',
  ZAI_API_KEY: 'zai-1',
  SILICONFLOW_API_KEY: 'sf-1',
  CLOUDFLARE_API_TOKEN: 'cf-1',
  CLOUDFLARE_ACCOUNT_ID: 'acc-1'
};

test('sanitizeWebEnv 剔除 SILICONFLOW_API_KEY，防止硅基流动密钥泄漏进 web 进程', () => {
  const webEnv = sanitizeWebEnv(sampleEnv);
  assert.equal(
    webEnv.SILICONFLOW_API_KEY,
    undefined,
    'SILICONFLOW_API_KEY 是 Agent 专用密钥，不应出现在 web 子进程 env 中'
  );
});

test('sanitizeWebEnv 剔除 SILICONFLOW_API_KEYS 与冷却配置，防止密钥池泄漏进 web 进程', () => {
  const webEnv = sanitizeWebEnv({
    SILICONFLOW_API_KEYS: 'pk-1,pk-2',
    SILICONFLOW_KEY_COOLDOWN_SECONDS: '86400'
  });
  assert.equal(
    webEnv.SILICONFLOW_API_KEYS,
    undefined,
    'SILICONFLOW_API_KEYS 是 Agent 专用密钥池，不应出现在 web 子进程 env 中'
  );
  assert.equal(webEnv.SILICONFLOW_KEY_COOLDOWN_SECONDS, undefined);
});

test('sanitizeWebEnv 剔除 Agent 专用模型配置', () => {
  const webEnv = sanitizeWebEnv(sampleEnv);
  for (const key of [
    'OPENAI_API_KEY',
    'OPENAI_IMAGE_MODEL',
    'RESUME_TEXT_MODEL',
    'RESUME_TEXT_PROVIDER',
    'RESUME_TEXT_FALLBACKS',
    'RESUME_PDF_MODEL',
    'RESUME_PDF_TIMEOUT_SECONDS',
    'RESUME_PDF_REASONING_EFFORT',
    'RESUME_PDF_TEXT_MODEL',
    'RESUME_PDF_VISION_MODEL',
    'RESUME_PDF_JUDGE_MODEL',
    'CLOUDFLARE_PIXEL_VISION_MODEL',
    'CLOUDFLARE_IMAGE_MODEL',
    'CLOUDFLARE_CUTOUT_MODEL',
    'ZAI_API_KEY',
    'CLOUDFLARE_API_TOKEN',
    'CLOUDFLARE_ACCOUNT_ID'
  ]) {
    assert.equal(webEnv[key], undefined, `${key} 应被剔除出 web 子进程 env`);
  }
});

test('sanitizeWebEnv 保留清洗清单之外的变量且不修改入参', () => {
  const input = { ...sampleEnv };
  const webEnv = sanitizeWebEnv(input);
  assert.equal(webEnv.PATH, '/usr/bin');
  assert.equal(webEnv.NODE_ENV, 'development');
  assert.equal(webEnv.AGENT_SERVICE_TOKEN, 'token-value');
  assert.equal(webEnv.DATABASE_URL, 'web-url');
  assert.equal(webEnv.AGENT_CHECKPOINT_DATABASE_URL, undefined);
  assert.equal(webEnv.POSTGRES_ADMIN_PASSWORD, undefined);
  assert.equal(webEnv.SERVER_HOST, '127.0.0.1');
  // 纯函数：调用方传入的对象（尤其是展开自 process.env 的副本）不被就地修改
  assert.deepEqual(
    Object.keys(input).sort(),
    Object.keys(sampleEnv).sort(),
    'sanitizeWebEnv 不应修改传入的 env 对象'
  );
});
