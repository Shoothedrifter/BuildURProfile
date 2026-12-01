import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeWebEnv, shareAgentConfigWithWeb } from './web-env.mjs';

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
  RESUME_TEXT_MODEL: 'glm-5.3',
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

test('sanitizeWebEnv 仍剔除既有六项 Agent 专用变量（防回归）', () => {
  const webEnv = sanitizeWebEnv(sampleEnv);
  for (const key of [
    'OPENAI_API_KEY',
    'OPENAI_IMAGE_MODEL',
    'RESUME_TEXT_MODEL',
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

test('shareAgentConfigWithWeb 只把 RESUME_TEXT_PROVIDER / RESUME_TEXT_FALLBACKS 从 .env.agent 透传给 web 子进程', () => {
  const webEnv = {};
  shareAgentConfigWithWeb(webEnv, {
    RESUME_TEXT_PROVIDER: 'zai',
    RESUME_TEXT_FALLBACKS: 'openai:deepseek-v4,zai:glm-5.3',
    RESUME_TEXT_MODEL: 'glm-5.3',
    ZAI_API_KEY: 'zai-1'
  });
  // 供应商名单不是密钥：上传页披露行要靠它显示「OpenAI / 智谱」；密钥与模型名仍只进 Agent 进程
  assert.equal(webEnv.RESUME_TEXT_PROVIDER, 'zai');
  assert.equal(webEnv.RESUME_TEXT_FALLBACKS, 'openai:deepseek-v4,zai:glm-5.3');
  assert.equal(webEnv.RESUME_TEXT_MODEL, undefined);
  assert.equal(webEnv.ZAI_API_KEY, undefined);
});

test('shareAgentConfigWithWeb 对 .env.agent 未声明的键不写入 web 子进程', () => {
  const webEnv = { PATH: '/usr/bin' };
  shareAgentConfigWithWeb(webEnv, {});
  assert.deepEqual(webEnv, { PATH: '/usr/bin' });
});
