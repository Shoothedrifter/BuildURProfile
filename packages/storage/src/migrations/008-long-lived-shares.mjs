// Keep expired and revoked snapshots inaccessible. Only extend live grants at cutover.
export default `
ALTER TABLE shares ALTER COLUMN expires_at DROP NOT NULL;
UPDATE shares AS s SET expires_at = NULL
FROM projects AS p JOIN entitlements AS e ON e.project_id = p.id
WHERE s.project_id = p.id AND p.deleted_at IS NULL AND e.status = 'ACTIVE'
  AND s.revoked_at IS NULL
  AND s.expires_at > floor(extract(epoch FROM statement_timestamp()) * 1000);
`;
