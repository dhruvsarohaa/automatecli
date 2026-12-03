DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='automatecli_runner') THEN
    CREATE ROLE automatecli_runner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname='automatecli_runner' AND
    (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Existing runner role has unsafe privileges';
  END IF;
END $$;
GRANT USAGE ON SCHEMA automatecli TO automatecli_runner;
GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

CREATE TABLE automatecli.runner_devices (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, workspace_id uuid NOT NULL, created_by uuid NOT NULL,
  label text NOT NULL CHECK (octet_length(label) BETWEEN 1 AND 120 AND label !~ '[[:cntrl:]]'),
  protocol_version integer NOT NULL CHECK (protocol_version=1),
  pairing_digest text CHECK (pairing_digest ~ '^[a-f0-9]{64}$'),
  credential_digest text CHECK (credential_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  pairing_expires_at timestamptz NOT NULL,
  paired_at timestamptz, credential_expires_at timestamptz, last_seen_at timestamptz,
  revoked_at timestamptz, revoked_by uuid REFERENCES automatecli.accounts(id),
  FOREIGN KEY (tenant_id, workspace_id, created_by) REFERENCES automatecli.memberships(tenant_id, workspace_id, account_id),
  CHECK ((paired_at IS NULL AND credential_expires_at IS NULL AND last_seen_at IS NULL) OR
    (paired_at IS NOT NULL AND credential_expires_at>paired_at AND last_seen_at>=paired_at AND pairing_digest IS NULL)),
  CHECK ((revoked_at IS NULL AND revoked_by IS NULL AND num_nonnulls(pairing_digest,credential_digest)=1
    AND (credential_digest IS NULL)=(paired_at IS NULL)) OR
    (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND pairing_digest IS NULL AND credential_digest IS NULL))
);
CREATE INDEX runner_devices_workspace_recent ON automatecli.runner_devices(workspace_id,created_at DESC,id);
CREATE INDEX runner_devices_available ON automatecli.runner_devices(workspace_id) WHERE revoked_at IS NULL;
ALTER TABLE automatecli.runner_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE automatecli.runner_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY runner_device_control ON automatecli.runner_devices TO automatecli_control USING (true) WITH CHECK (true);
GRANT SELECT,INSERT,UPDATE ON automatecli.runner_devices TO automatecli_control;

CREATE FUNCTION automatecli.create_runner_pairing(selected_workspace uuid, device uuid, device_label text, proof text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE membership record; expires timestamptz;
BEGIN
  SELECT * INTO membership FROM automatecli.authorize_workspace(selected_workspace);
  IF membership.role IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace owner authority is required'; END IF;
  PERFORM pg_advisory_xact_lock(193870125,hashtext(selected_workspace::text));
  IF (SELECT count(*) FROM automatecli.runner_devices d WHERE d.workspace_id=selected_workspace AND d.revoked_at IS NULL
      AND coalesce(d.credential_expires_at,d.pairing_expires_at)>clock_timestamp())>=10 OR
    (SELECT count(*) FROM automatecli.runner_devices d WHERE d.workspace_id=selected_workspace AND d.created_at>clock_timestamp()-interval '15 minutes')>=20 THEN
    RAISE EXCEPTION USING ERRCODE='RD001',MESSAGE='Workspace device enrollment limit reached';
  END IF;
  expires := clock_timestamp()+interval '10 minutes';
  INSERT INTO automatecli.runner_devices(id,tenant_id,workspace_id,created_by,label,protocol_version,pairing_digest,pairing_expires_at)
    VALUES(device,membership.tenant_id,selected_workspace,membership.account_id,device_label,1,proof,expires);
  RETURN expires;
END $$;

CREATE FUNCTION automatecli.list_runner_devices(selected_workspace uuid)
RETURNS TABLE(id uuid,label text,protocol_version integer,state text,created_at timestamptz,paired_at timestamptz,last_seen_at timestamptz,
  expires_at timestamptz,revoked_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE membership record;
BEGIN
  SELECT * INTO membership FROM automatecli.authorize_workspace(selected_workspace);
  IF membership.role IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace owner authority is required'; END IF;
  RETURN QUERY SELECT d.id,d.label,d.protocol_version,
    CASE WHEN d.revoked_at IS NOT NULL THEN 'revoked' WHEN coalesce(d.credential_expires_at,d.pairing_expires_at)<=clock_timestamp() THEN 'expired'
      WHEN d.paired_at IS NULL THEN 'pending' ELSE 'paired' END,
    d.created_at,d.paired_at,d.last_seen_at,coalesce(d.credential_expires_at,d.pairing_expires_at),d.revoked_at
    FROM automatecli.runner_devices d WHERE d.tenant_id=membership.tenant_id AND d.workspace_id=selected_workspace
    ORDER BY d.created_at DESC,d.id LIMIT 100;
END $$;

CREATE FUNCTION automatecli.revoke_runner_device(selected_workspace uuid, device uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE membership record;
BEGIN
  SELECT * INTO membership FROM automatecli.authorize_workspace(selected_workspace);
  IF membership.role IS DISTINCT FROM 'owner' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace owner authority is required'; END IF;
  UPDATE automatecli.runner_devices d SET pairing_digest=NULL,credential_digest=NULL,revoked_at=clock_timestamp(),revoked_by=membership.account_id
    WHERE d.id=device AND d.tenant_id=membership.tenant_id AND d.workspace_id=selected_workspace AND d.revoked_at IS NULL;
  RETURN EXISTS (SELECT 1 FROM automatecli.runner_devices d WHERE d.id=device AND d.tenant_id=membership.tenant_id AND d.workspace_id=selected_workspace);
END $$;

CREATE FUNCTION automatecli.inspect_runner_pairing(device uuid, proof text)
RETURNS TABLE(workspace_id uuid,workspace_name text,pairing_expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
  SELECT d.workspace_id,w.name,d.pairing_expires_at FROM automatecli.runner_devices d
    JOIN automatecli.workspaces w ON w.tenant_id=d.tenant_id AND w.id=d.workspace_id
    JOIN automatecli.memberships m ON m.tenant_id=d.tenant_id AND m.workspace_id=d.workspace_id AND m.account_id=d.created_by
    JOIN automatecli.accounts a ON a.id=d.created_by
    WHERE d.id=device AND d.pairing_digest=proof AND d.pairing_expires_at>clock_timestamp()
      AND d.revoked_at IS NULL AND m.role='owner' AND m.revoked_at IS NULL AND a.disabled_at IS NULL
$$;

CREATE FUNCTION automatecli.consume_runner_pairing(device uuid, selected_workspace uuid, proof text, credential text, version integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE bound_at timestamptz;
BEGIN
  IF version IS DISTINCT FROM 1 OR credential IS NULL OR credential !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  PERFORM 1 FROM automatecli.runner_devices d
    JOIN automatecli.memberships m ON m.tenant_id=d.tenant_id AND m.workspace_id=d.workspace_id AND m.account_id=d.created_by
    JOIN automatecli.accounts a ON a.id=d.created_by
    WHERE d.id=device AND d.workspace_id=selected_workspace AND d.pairing_digest=proof AND d.revoked_at IS NULL
      AND d.pairing_expires_at>clock_timestamp() AND m.role='owner' AND m.revoked_at IS NULL AND a.disabled_at IS NULL FOR SHARE OF a,m;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM automatecli.runner_devices d WHERE d.id=device FOR UPDATE;
  -- Recheck time after a lock wait and let concurrent redemption consume at most once.
  bound_at := clock_timestamp();
  UPDATE automatecli.runner_devices d SET pairing_digest=NULL,credential_digest=credential,paired_at=bound_at,
    credential_expires_at=bound_at+interval '90 days',last_seen_at=bound_at
    WHERE d.id=device AND d.workspace_id=selected_workspace AND d.pairing_digest=proof AND d.revoked_at IS NULL AND d.pairing_expires_at>bound_at;
  RETURN FOUND;
END $$;

CREATE FUNCTION automatecli.runner_device_status(device uuid, selected_workspace uuid, credential text, version integer, seen boolean)
RETURNS TABLE(id uuid,workspace_id uuid,label text,protocol_version integer,credential_expires_at timestamptz,last_seen_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
BEGIN
  IF seen THEN
    UPDATE automatecli.runner_devices d SET last_seen_at=greatest(d.last_seen_at,clock_timestamp()) WHERE d.id=device AND d.workspace_id=selected_workspace
      AND d.credential_digest=credential AND d.protocol_version=version AND d.revoked_at IS NULL AND d.credential_expires_at>clock_timestamp();
  END IF;
  RETURN QUERY SELECT d.id,d.workspace_id,d.label,d.protocol_version,d.credential_expires_at,d.last_seen_at
    FROM automatecli.runner_devices d WHERE d.id=device AND d.workspace_id=selected_workspace AND d.credential_digest=credential
      AND d.protocol_version=version AND d.revoked_at IS NULL AND d.credential_expires_at>clock_timestamp();
END $$;

ALTER FUNCTION automatecli.create_runner_pairing(uuid,uuid,text,text) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.list_runner_devices(uuid) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.revoke_runner_device(uuid,uuid) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.inspect_runner_pairing(uuid,text) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.consume_runner_pairing(uuid,uuid,text,text,integer) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.runner_device_status(uuid,uuid,text,integer,boolean) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.create_runner_pairing(uuid,uuid,text,text),automatecli.list_runner_devices(uuid),automatecli.revoke_runner_device(uuid,uuid),
  automatecli.inspect_runner_pairing(uuid,text),automatecli.consume_runner_pairing(uuid,uuid,text,text,integer),automatecli.runner_device_status(uuid,uuid,text,integer,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.create_runner_pairing(uuid,uuid,text,text),automatecli.list_runner_devices(uuid),automatecli.revoke_runner_device(uuid,uuid) TO automatecli_app;
GRANT EXECUTE ON FUNCTION automatecli.inspect_runner_pairing(uuid,text),automatecli.consume_runner_pairing(uuid,uuid,text,text,integer),automatecli.runner_device_status(uuid,uuid,text,integer,boolean) TO automatecli_runner;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
