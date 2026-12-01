import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ServiceError } from "./service.mjs";
import { transaction } from "./database.mjs";

const ATTEMPT_WINDOW = 15 * 60 * 1000;
const MAX_ATTEMPTS = 12;
const FORMAT = /^BURP-([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})$/;
const invalid = () => new ServiceError(404, "恢复 ID 无效，或对应的项目已无法恢复。");

export function createProjectRecovery({ db, service, secret, now = Date.now }) {
  const proof = id => createHmac("sha256", secret).update(`project-recovery:v1:${id}`).digest("base64url");

  async function issue(owner, projectId) {
    return transaction(db, async () => {
      const project = await db.prepare(`SELECT id,recovery_id FROM projects
        WHERE id=? AND owner_session_id=? AND deleted_at IS NULL FOR UPDATE`).get(projectId, owner);
      if (!project) throw invalid();
      if (!await db.prepare("SELECT 1 FROM entitlements WHERE project_id=? AND status='ACTIVE'").get(project.id)) {
        throw new ServiceError(402, "完成购买后即可获取项目恢复 ID。");
      }
      const recoveryId = project.recovery_id ?? randomUUID();
      if (!project.recovery_id) {
        await db.prepare("UPDATE projects SET recovery_id=? WHERE id=?").run(recoveryId, project.id);
      }
      return { recoveryId: `BURP-${recoveryId}.${proof(recoveryId)}` };
    });
  }

  async function restore(owner, value) {
    const time = now(), cutoff = time - ATTEMPT_WINDOW;
    const attempt = await db.prepare(`UPDATE sessions SET
      recovery_attempts=CASE WHEN recovery_window<=? THEN 1 ELSE recovery_attempts+1 END,
      recovery_window=CASE WHEN recovery_window<=? THEN ? ELSE recovery_window END
      WHERE id=? AND (recovery_window<=? OR recovery_attempts<?) RETURNING id`)
      .get(cutoff, cutoff, time, owner, cutoff, MAX_ATTEMPTS);
    if (!attempt) throw new ServiceError(429, "恢复尝试次数过多，请稍后重试。");
    const match = typeof value === "string" && FORMAT.exec(value.trim());
    if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(proof(match[1])))) throw invalid();

    return transaction(db, async () => {
      const locator = await db.prepare(`SELECT p.id,p.resume_id,r.file_id FROM projects p
        LEFT JOIN resumes r ON r.id=p.resume_id WHERE p.recovery_id=? AND p.deleted_at IS NULL`).get(match[1]);
      if (!locator) throw invalid();

      // Purging a resume also locks the file before touching its resume and project.
      const file = locator.file_id && await db.prepare("SELECT * FROM resume_files WHERE id=? FOR UPDATE").get(locator.file_id);
      const resume = file && await db.prepare("SELECT * FROM resumes WHERE id=? FOR UPDATE").get(locator.resume_id);
      const project = await db.prepare(`SELECT * FROM projects WHERE id=? AND deleted_at IS NULL FOR UPDATE`).get(locator.id);
      if (!project || !await db.prepare("SELECT 1 FROM entitlements WHERE project_id=? AND status='ACTIVE'").get(project.id)) throw invalid();
      if (project.owner_session_id === owner) return service.getProject(owner, project.id);

      if (resume && file.expires_at > now()) {
        const priorOwner = project.owner_session_id;
        if (resume.owner_session_id !== priorOwner || file.owner_session_id !== priorOwner) throw invalid();
        await db.prepare("UPDATE resume_files SET owner_session_id=? WHERE id=?").run(owner, file.id);
        await db.prepare("UPDATE resumes SET owner_session_id=?,latest_generation_id=NULL WHERE id=?").run(owner, resume.id);
        await db.prepare(`UPDATE resume_parse_tasks SET
          status=CASE WHEN status IN ('QUEUED','RUNNING','CANCELLING') THEN 'CANCELLED' ELSE status END,
          lease_token=NULL,lease_until=NULL WHERE resume_id=?`).run(resume.id);
        await db.prepare("UPDATE resume_reparse_candidates SET owner_session_id=? WHERE resume_id=?").run(owner, resume.id);
      }
      await db.prepare("UPDATE projects SET owner_session_id=? WHERE id=?").run(owner, project.id);
      return service.getProject(owner, project.id);
    });
  }

  return { issue, restore };
}
