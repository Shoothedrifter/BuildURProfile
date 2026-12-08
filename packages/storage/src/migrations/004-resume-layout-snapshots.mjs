export default `
CREATE TABLE resume_layout_snapshots (
  task_id TEXT PRIMARY KEY REFERENCES resume_parse_tasks(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES resume_files(id) ON DELETE CASCADE,
  source_revision TEXT NOT NULL,
  layout_json TEXT NOT NULL,
  plan_json TEXT NOT NULL
);
CREATE INDEX resume_layout_snapshots_file_revision ON resume_layout_snapshots(file_id, source_revision);
`;
