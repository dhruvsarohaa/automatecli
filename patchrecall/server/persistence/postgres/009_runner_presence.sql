GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

-- Refresh presence only after authenticating the device. Keep a transaction
-- lock even on the throttled path so revocation still fences dispatch.
CREATE OR REPLACE FUNCTION automatecli.authorize_runner_dispatch(device uuid, selected_workspace uuid, credential text, version integer)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE expiration timestamptz;
BEGIN
  UPDATE automatecli.runner_devices d SET last_seen_at=greatest(d.last_seen_at,clock_timestamp())
    WHERE d.id=device AND d.workspace_id=selected_workspace AND d.credential_digest=credential AND d.protocol_version=version
      AND d.revoked_at IS NULL AND d.credential_expires_at>clock_timestamp()
      AND d.last_seen_at<=clock_timestamp()-interval '15 seconds'
    RETURNING d.credential_expires_at INTO expiration;
  IF NOT FOUND THEN
    SELECT d.credential_expires_at INTO expiration FROM automatecli.runner_devices d WHERE d.id=device AND d.workspace_id=selected_workspace
      AND d.credential_digest=credential AND d.protocol_version=version AND d.revoked_at IS NULL FOR SHARE;
  END IF;
  RETURN CASE WHEN expiration>clock_timestamp() THEN expiration END;
END $$;

REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
