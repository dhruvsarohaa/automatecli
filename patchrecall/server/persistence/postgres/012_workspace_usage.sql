CREATE INDEX usage_reservations_workspace ON automatecli.usage_reservations(tenant_id,workspace_id);
CREATE INDEX usage_operations_workspace ON automatecli.usage_operations(tenant_id,workspace_id);

GRANT CREATE ON SCHEMA automatecli TO automatecli_control;
CREATE FUNCTION automatecli.workspace_usage(selected_workspace uuid)
RETURNS TABLE (
  tenant_cap text, settled text, reserved text, unresolved_max text,
  unresolved_operations text, customer_reported_operations text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, automatecli AS $$
DECLARE selected_tenant uuid;
BEGIN
  SELECT a.tenant_id INTO selected_tenant FROM automatecli.authorize_workspace(selected_workspace) a;
  IF selected_tenant IS NULL OR NOT automatecli.can_access(selected_tenant,selected_workspace,true) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace writer authority is required';
  END IF;
  RETURN QUERY
    WITH balances AS (
      SELECT coalesce(sum(r.settled_microunits),0) AS used,
             coalesce(sum(greatest(r.limit_microunits-r.pending_microunits-r.settled_microunits,0)) FILTER (WHERE NOT r.closed),0) AS held,
             coalesce(sum(r.pending_microunits),0) AS unresolved
        FROM automatecli.usage_reservations r
        WHERE (r.tenant_id,r.workspace_id)=(selected_tenant,selected_workspace)
    ), receipts AS (
      SELECT count(*) FILTER (WHERE o.outcome='unknown') AS unresolved_count,
             count(*) FILTER (WHERE o.payer='customer' AND o.outcome='reported') AS customer_count
        FROM automatecli.usage_operations o
        WHERE (o.tenant_id,o.workspace_id)=(selected_tenant,selected_workspace)
    )
    SELECT coalesce((SELECT c.cap_microunits FROM automatecli.usage_tenant_caps c WHERE c.tenant_id=selected_tenant),0)::text,
           b.used::text,b.held::text,b.unresolved::text,r.unresolved_count::text,r.customer_count::text
      FROM balances b CROSS JOIN receipts r;
END $$;
ALTER FUNCTION automatecli.workspace_usage(uuid) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.workspace_usage(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.workspace_usage(uuid) TO automatecli_app;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
