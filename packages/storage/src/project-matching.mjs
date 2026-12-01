/** Call after locking the resume, before changing its active project. */
export function activeResumeProject(db, owner, resumeId) {
  return db.prepare(`SELECT * FROM projects
    WHERE owner_session_id=? AND resume_id=? AND deleted_at IS NULL FOR UPDATE`).get(owner, resumeId);
}
