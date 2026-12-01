export const duplicateProjects = `
  SELECT id FROM (
    SELECT p.id, row_number() OVER (
      PARTITION BY p.resume_id ORDER BY
        EXISTS (SELECT 1 FROM entitlements e WHERE e.project_id=p.id AND e.status='ACTIVE') DESC,
        p.updated_at DESC, p.id
    ) AS position
    FROM projects p WHERE p.resume_id IS NOT NULL AND p.deleted_at IS NULL
  ) ranked WHERE position > 1`;

export default `
ALTER TABLE resumes ADD COLUMN latest_generation_id TEXT;
ALTER TABLE generations ADD COLUMN base_project_id TEXT, ADD COLUMN base_project_revision BIGINT;
ALTER TABLE projects ADD COLUMN recovery_id TEXT UNIQUE;
ALTER TABLE sessions ADD COLUMN recovery_window BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN recovery_attempts INTEGER NOT NULL DEFAULT 0;

CREATE TEMP TABLE duplicate_resume_projects ON COMMIT DROP AS ${duplicateProjects};
DELETE FROM payment_events WHERE out_trade_no IN (
  SELECT out_trade_no FROM orders WHERE project_id IN (SELECT id FROM duplicate_resume_projects)
);
DELETE FROM entitlements WHERE project_id IN (SELECT id FROM duplicate_resume_projects);
DELETE FROM orders WHERE project_id IN (SELECT id FROM duplicate_resume_projects);
DELETE FROM shares WHERE project_id IN (SELECT id FROM duplicate_resume_projects);
DELETE FROM downloads WHERE project_id IN (SELECT id FROM duplicate_resume_projects);
DELETE FROM deliveries WHERE project_id IN (SELECT id FROM duplicate_resume_projects);
DELETE FROM github_deployments WHERE project_id IN (SELECT id FROM duplicate_resume_projects);
DELETE FROM generations WHERE project_id IN (SELECT id FROM duplicate_resume_projects);
DELETE FROM projects WHERE id IN (SELECT id FROM duplicate_resume_projects);

-- Old in-flight requests lack the project version needed for a safe write.
UPDATE generations SET status='CANCELLED',lease_token=NULL,lease_until=NULL
  WHERE resume_request_json IS NOT NULL AND status IN ('QUEUED','RUNNING');
CREATE UNIQUE INDEX one_active_project_per_resume ON projects(resume_id)
  WHERE resume_id IS NOT NULL AND deleted_at IS NULL;
`;
