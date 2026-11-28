GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

CREATE INDEX usage_operations_platform_overruns ON automatecli.usage_operations(id)
  WHERE payer='platform' AND outcome='reported' AND platform_microunits>max_microunits;

-- Export only a global operational snapshot. No arguments or row-level usage data.
CREATE FUNCTION automatecli.budget_health()
RETURNS TABLE (
  "paidEnabled" boolean, "capMicrounits" text, "exposureMicrounits" text, "settledMicrounits" text,
  "pendingMicrounits" text, "globalOverCap" boolean, "tenantsOverCap" bigint,
  "unresolvedPlatformOperations" bigint, "unresolvedNeedsReconciliation" bigint, "operationOverruns" bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
  WITH tenant_exposure AS (
    SELECT tenant_id, sum(exposure_microunits) AS exposure, sum(settled_microunits) AS settled,
      sum(pending_microunits) AS pending
    FROM automatecli.usage_reservations WHERE exposure_microunits>0 GROUP BY tenant_id
  ), ledger AS (
    SELECT coalesce(sum(t.exposure),0) AS exposure, coalesce(sum(t.settled),0) AS settled,
      coalesce(sum(t.pending),0) AS pending, count(*) FILTER (WHERE t.exposure>coalesce(cap.cap_microunits,0)) AS tenants_over_cap
    FROM tenant_exposure t LEFT JOIN automatecli.usage_tenant_caps cap USING(tenant_id)
  ), unresolved AS (
    SELECT count(*) AS operations,
      count(*) FILTER (WHERE r.closed OR j.queue_status='reconciliation_required') AS needs_reconciliation
    FROM automatecli.usage_operations o
    JOIN automatecli.usage_reservations r USING(job_id)
    JOIN automatecli.jobs j ON j.id=o.job_id
    WHERE o.payer='platform' AND o.outcome='unknown'
  )
  SELECT s.paid_enabled, s.cap_microunits::text, l.exposure::text, l.settled::text, l.pending::text,
    l.exposure>s.cap_microunits, l.tenants_over_cap, u.operations, u.needs_reconciliation,
    (SELECT count(*) FROM automatecli.usage_operations
      WHERE payer='platform' AND outcome='reported' AND platform_microunits>max_microunits)
  FROM automatecli.usage_budget_settings s CROSS JOIN ledger l CROSS JOIN unresolved u WHERE s.id=1
$$;

ALTER FUNCTION automatecli.budget_health() OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.budget_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.budget_health() TO automatecli_worker;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
