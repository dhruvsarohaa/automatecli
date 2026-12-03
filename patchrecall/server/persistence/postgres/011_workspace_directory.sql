CREATE INDEX memberships_active_account_workspace
  ON automatecli.memberships(account_id, workspace_id) WHERE revoked_at IS NULL;

-- The directory selects the authenticated account from the current session.
-- The cursor controls ordering only and cannot broaden membership.
CREATE FUNCTION automatecli.list_current_workspaces(after_id uuid)
RETURNS TABLE(id uuid, name text, role text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog, automatecli AS $$
  SELECT w.id, w.name, m.role
    FROM automatecli.memberships m
    JOIN automatecli.workspaces w ON (w.tenant_id, w.id) = (m.tenant_id, m.workspace_id)
    WHERE m.account_id = automatecli.current_account_id()
      AND m.revoked_at IS NULL AND (after_id IS NULL OR m.workspace_id > after_id)
    ORDER BY m.workspace_id
    LIMIT 101
$$;
REVOKE ALL ON FUNCTION automatecli.list_current_workspaces(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.list_current_workspaces(uuid) TO automatecli_app;
