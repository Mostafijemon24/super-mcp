-- Discover which tenant has claimable durable work.
-- Returns only an organization id. The worker then claims and completes that
-- execution under tenant RLS. This does not grant access to credentials or
-- other tenant tables.

CREATE OR REPLACE FUNCTION control_next_organization(p_now timestamptz)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT organization_id
  FROM public.control_executions
  WHERE (
      state IN ('QUEUED', 'WAITING', 'RETRY_WAIT')
      AND (not_before IS NULL OR not_before <= p_now)
    )
    OR (
      state IN ('CLAIMED', 'RUNNING', 'VERIFYING')
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at <= p_now
    )
  ORDER BY queued_at, id
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION control_next_organization(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control_next_organization(timestamptz) TO supermcp_app;
