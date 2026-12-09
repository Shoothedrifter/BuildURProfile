export default `
WITH retired AS (
  UPDATE resume_parse_tasks
  SET status=CASE WHEN status='CANCELLING' THEN 'CANCELLED' ELSE 'FAILED' END,
      error_code=CASE WHEN status='CANCELLING' THEN NULL ELSE 'PARSE_WORKFLOW_RETIRED' END,
      lease_token=NULL, lease_until=NULL, worker_id=NULL,
      updated_at=(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) * 1000)::bigint
  WHERE workflow_version <> 'resume-parse-v8' AND status IN ('QUEUED','RUNNING','CANCELLING')
  RETURNING id, resume_id, candidate_id, insertion_order, status, updated_at
)
UPDATE resumes r SET status=t.status, updated_at=t.updated_at
FROM retired t
WHERE r.id=t.resume_id AND t.candidate_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM resume_parse_tasks newer
    WHERE newer.resume_id=r.id AND newer.candidate_id IS NULL AND newer.insertion_order>t.insertion_order
  );

UPDATE generations
SET status=CASE WHEN status='CANCELLING' OR cancel_requested_at IS NOT NULL THEN 'CANCELLED' ELSE 'FAILED' END,
    error=CASE WHEN status='CANCELLING' OR cancel_requested_at IS NOT NULL THEN NULL
               ELSE '生成规则已更新，请重新提交作品。' END,
    lease_token=NULL, lease_until=NULL,
    updated_at=(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) * 1000)::bigint
WHERE status IN ('QUEUED','RUNNING','CANCELLING') AND NOT (
  (workflow_version='python-agent-v12' AND portrait_asset_id IS NULL)
  OR (workflow_version='python-agent-v6' AND portrait_asset_id IS NOT NULL AND style_id IS NOT DISTINCT FROM 'cyber-lofi-print-v1')
  OR (workflow_version='python-agent-v11' AND portrait_asset_id IS NOT NULL AND style_id IS NOT DISTINCT FROM 'pixel-halfbody-v1')
);
`;
