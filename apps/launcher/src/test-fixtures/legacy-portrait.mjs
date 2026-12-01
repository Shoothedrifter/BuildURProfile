import { randomUUID } from "node:crypto";
import { cleanConfig } from "../../../../packages/contracts/src/validation.mjs";
import { cleanGenerationBrief } from "../../../../packages/storage/src/generation/brief.mjs";

export async function seedLegacyPortrait(db, owner, { portraitAssetId, idempotencyKey, config, brief, now = Date.now() }) {
  const id = randomUUID();
  await db.prepare(`INSERT INTO generations
    (id, owner_session_id, portrait_asset_id, style_id, config_json, brief_json, idempotency_key, workflow_version, status, created_at, updated_at)
    VALUES (?, ?, ?, 'lofi-print-anime', ?, ?, ?, ?, 'QUEUED', ?, ?)`)
    .run(id, owner, portraitAssetId, config ? cleanConfig(config) : null,
      brief ? JSON.stringify(cleanGenerationBrief(brief)) : null, idempotencyKey,
      (brief ?? config)?.templateId ? "python-agent-v6" : "python-agent-v2", now, now);
  return { id };
}
