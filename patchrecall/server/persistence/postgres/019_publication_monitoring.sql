GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

-- Export only a global operational snapshot of publication progress. No arguments,
-- identifiers, repository targets, reasons or observations leave this function.
CREATE FUNCTION automatecli.publication_health()
RETURNS TABLE (
  "publishing" integer, "waiting" integer, "stalled" integer, "reconciliationRequired" integer,
  "oldestWaitingMs" double precision, "oldestUnresolvedMs" double precision
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
  WITH open_operations AS (
    SELECT stage, updated_at,
      CASE
        WHEN stage='reconciliation-required' THEN 'reconciliation'
        WHEN lease_expires_at>statement_timestamp() THEN 'active'
        -- The next claim moves these to reconciliation: the lease expired or an external effect may have started.
        WHEN lease_id IS NOT NULL OR stage IN ('push-intent','pr-intent') THEN 'stalled'
        ELSE 'waiting'
      END AS state
    FROM automatecli.publication_operations
    WHERE stage NOT IN ('complete','aborted')
  )
  SELECT (count(*) FILTER (WHERE state='active'))::integer,
    (count(*) FILTER (WHERE state='waiting'))::integer,
    (count(*) FILTER (WHERE state='stalled'))::integer,
    (count(*) FILTER (WHERE state='reconciliation'))::integer,
    coalesce(greatest(0, floor(extract(epoch FROM statement_timestamp() -
      min(updated_at) FILTER (WHERE state='waiting')) * 1000)), 0)::double precision,
    coalesce(greatest(0, floor(extract(epoch FROM statement_timestamp() -
      min(updated_at) FILTER (WHERE state IN ('stalled','reconciliation'))) * 1000)), 0)::double precision
  FROM open_operations
$$;

ALTER FUNCTION automatecli.publication_health() OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.publication_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.publication_health() TO automatecli_worker;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
