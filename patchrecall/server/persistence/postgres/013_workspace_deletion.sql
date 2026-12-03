-- The record has no foreign keys so it survives removal of workspace data.
CREATE TABLE automatecli.workspace_deletions (
  workspace_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL
);
ALTER TABLE automatecli.workspace_deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE automatecli.workspace_deletions FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_deletion_control ON automatecli.workspace_deletions
  TO automatecli_control USING (true) WITH CHECK (true);
GRANT SELECT,INSERT ON automatecli.workspace_deletions TO automatecli_control;
GRANT UPDATE(revoked_at,revision) ON automatecli.memberships TO automatecli_control;
GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

CREATE FUNCTION automatecli.apply_workspace_deletion(selected uuid, tenant uuid, actor uuid, requested timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(193870126,hashtext(selected::text));
  IF EXISTS (SELECT 1 FROM automatecli.workspaces w WHERE w.id=selected AND w.tenant_id<>tenant) THEN
    RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='Workspace deletion scope changed';
  END IF;
  INSERT INTO automatecli.workspace_deletions(workspace_id,tenant_id,requested_by,requested_at)
    VALUES(selected,tenant,actor,requested) ON CONFLICT DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM automatecli.workspace_deletions d WHERE d.workspace_id=selected
    AND ROW(d.tenant_id,d.requested_by,d.requested_at)=ROW(tenant,actor,requested)) THEN
    RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='Workspace deletion receipt differs';
  END IF;
  UPDATE automatecli.memberships m SET revoked_at=clock_timestamp(),revision=m.revision+1
    WHERE m.tenant_id=tenant AND m.workspace_id=selected AND m.revoked_at IS NULL;
END $$;

CREATE FUNCTION automatecli.block_deleted_workspace_membership()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
BEGIN
  IF NEW.revoked_at IS NULL THEN
    PERFORM pg_advisory_xact_lock(193870126,hashtext(NEW.workspace_id::text));
    IF EXISTS (SELECT 1 FROM automatecli.workspace_deletions d WHERE d.workspace_id=NEW.workspace_id) THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='A workspace deletion blocks membership activation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER block_deleted_workspace_membership BEFORE INSERT OR UPDATE ON automatecli.memberships
  FOR EACH ROW EXECUTE FUNCTION automatecli.block_deleted_workspace_membership();

CREATE FUNCTION automatecli.workspace_deletion_receipt(selected uuid)
RETURNS timestamptz LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,automatecli AS $$
  SELECT d.requested_at FROM automatecli.workspace_deletions d WHERE d.workspace_id=selected
    AND selected::text=current_setting('automatecli.workspace_id',true)
    AND d.requested_by=automatecli.current_account_id()
$$;

CREATE FUNCTION automatecli.request_workspace_deletion(selected uuid, confirmation text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE actor uuid; approved record; requested timestamptz; expires timestamptz;
BEGIN
  actor := automatecli.current_account_id();
  IF actor IS NULL OR selected::text IS DISTINCT FROM current_setting('automatecli.workspace_id',true) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace owner authority is required';
  END IF;
  PERFORM pg_advisory_xact_lock(193870126,hashtext(selected::text));
  requested := automatecli.workspace_deletion_receipt(selected);
  IF requested IS NOT NULL THEN RETURN requested; END IF;
  SELECT * INTO approved FROM automatecli.authorize_workspace(selected);
  IF approved.role IS DISTINCT FROM 'owner' OR approved.account_id IS DISTINCT FROM actor THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace owner authority is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM automatecli.workspaces w WHERE w.id=selected AND w.tenant_id=approved.tenant_id AND w.name=confirmation) THEN
    RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='Workspace confirmation differs from its current name';
  END IF;
  SELECT least(s.expires_at,NULLIF(current_setting('automatecli.principal_expires',true),'')::timestamptz)
    INTO expires FROM automatecli.sessions s WHERE s.account_id=actor AND s.provider_session_id=current_setting('automatecli.session_id',true);
  requested := date_trunc('milliseconds',clock_timestamp());
  PERFORM automatecli.apply_workspace_deletion(selected,approved.tenant_id,actor,requested);
  IF expires IS NULL OR expires<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='The requesting session expired before the deletion was accepted';
  END IF;
  RETURN requested;
END $$;

-- Presence and dispatch credentials may outlive the member who paired a device.
-- Fence those credentials as well. Existing runners stop on authority loss.
CREATE OR REPLACE FUNCTION automatecli.runner_device_status(device uuid, selected_workspace uuid, credential text, version integer, seen boolean)
RETURNS TABLE(id uuid,workspace_id uuid,label text,protocol_version integer,credential_expires_at timestamptz,last_seen_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM automatecli.workspace_deletions x WHERE x.workspace_id=selected_workspace) THEN RETURN; END IF;
  IF seen THEN
    UPDATE automatecli.runner_devices d SET last_seen_at=greatest(d.last_seen_at,clock_timestamp()) WHERE d.id=device AND d.workspace_id=selected_workspace
      AND d.credential_digest=credential AND d.protocol_version=version AND d.revoked_at IS NULL AND d.credential_expires_at>clock_timestamp();
  END IF;
  RETURN QUERY SELECT d.id,d.workspace_id,d.label,d.protocol_version,d.credential_expires_at,d.last_seen_at
    FROM automatecli.runner_devices d WHERE d.id=device AND d.workspace_id=selected_workspace AND d.credential_digest=credential
      AND d.protocol_version=version AND d.revoked_at IS NULL AND d.credential_expires_at>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM automatecli.workspace_deletions x WHERE x.workspace_id=selected_workspace);
END $$;
CREATE OR REPLACE FUNCTION automatecli.authorize_runner_dispatch(device uuid, selected_workspace uuid, credential text, version integer)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE expiration timestamptz;
BEGIN
  SELECT d.credential_expires_at INTO expiration FROM automatecli.runner_devices d WHERE d.id=device AND d.workspace_id=selected_workspace
    AND d.credential_digest=credential AND d.protocol_version=version AND d.revoked_at IS NULL FOR SHARE;
  IF EXISTS (SELECT 1 FROM automatecli.workspace_deletions x WHERE x.workspace_id=selected_workspace) THEN RETURN NULL; END IF;
  RETURN CASE WHEN expiration>clock_timestamp() THEN expiration END;
END $$;

ALTER FUNCTION automatecli.apply_workspace_deletion(uuid,uuid,uuid,timestamptz) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.block_deleted_workspace_membership() OWNER TO automatecli_control;
ALTER FUNCTION automatecli.workspace_deletion_receipt(uuid) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.request_workspace_deletion(uuid,text) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.apply_workspace_deletion(uuid,uuid,uuid,timestamptz),automatecli.block_deleted_workspace_membership(),
  automatecli.workspace_deletion_receipt(uuid),automatecli.request_workspace_deletion(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.workspace_deletion_receipt(uuid),automatecli.request_workspace_deletion(uuid,text) TO automatecli_app;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
