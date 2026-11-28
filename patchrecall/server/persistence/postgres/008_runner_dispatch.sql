GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

-- Share-lock the device until the applying queue transaction commits. Revocation
-- and lease changes then have a single order, even when served by separate API pools.
CREATE FUNCTION automatecli.authorize_runner_dispatch(device uuid, selected_workspace uuid, credential text, version integer)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE expiration timestamptz;
BEGIN
  SELECT d.credential_expires_at INTO expiration FROM automatecli.runner_devices d WHERE d.id=device AND d.workspace_id=selected_workspace
    AND d.credential_digest=credential AND d.protocol_version=version AND d.revoked_at IS NULL FOR SHARE;
  RETURN CASE WHEN expiration>clock_timestamp() THEN expiration END;
END $$;

ALTER FUNCTION automatecli.authorize_runner_dispatch(uuid,uuid,text,integer) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.authorize_runner_dispatch(uuid,uuid,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.authorize_runner_dispatch(uuid,uuid,text,integer) TO automatecli_worker;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
