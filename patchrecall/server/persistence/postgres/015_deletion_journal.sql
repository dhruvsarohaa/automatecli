GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

-- The original requester may replicate their own newly committed status.
-- Ordinary API connections still cannot read the tombstone table.
CREATE FUNCTION automatecli.workspace_deletion_journal_record(selected uuid)
RETURNS TABLE(tenant_id uuid,requested_by uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,automatecli AS $$
  SELECT d.tenant_id,d.requested_by FROM automatecli.workspace_deletions d
    WHERE d.workspace_id=selected AND selected::text=current_setting('automatecli.workspace_id',true)
      AND d.requested_by=automatecli.current_account_id()
$$;

-- Startup may prove exact journal entries exist without enumerating deletions.
CREATE FUNCTION automatecli.deletion_journal_current(entries jsonb)
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,automatecli AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM jsonb_to_recordset(entries)
      AS e("workspaceId" uuid,"tenantId" uuid,"requestedBy" uuid,"requestedAt" timestamptz)
    WHERE NOT EXISTS (
      SELECT 1 FROM automatecli.workspace_deletions d WHERE
        (d.workspace_id,d.tenant_id,d.requested_by,d.requested_at)=
        (e."workspaceId",e."tenantId",e."requestedBy",e."requestedAt")
    )
  )
$$;

ALTER FUNCTION automatecli.workspace_deletion_journal_record(uuid) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.deletion_journal_current(jsonb) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.workspace_deletion_journal_record(uuid),automatecli.deletion_journal_current(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.workspace_deletion_journal_record(uuid),automatecli.deletion_journal_current(jsonb) TO automatecli_app;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
