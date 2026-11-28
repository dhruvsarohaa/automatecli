ALTER TABLE automatecli.artifacts DROP CONSTRAINT artifacts_status_check;
ALTER TABLE automatecli.artifacts ADD CONSTRAINT artifacts_status_check
  CHECK(status IN ('pending','complete','expiring','expired'));
ALTER TABLE automatecli.artifacts ADD COLUMN expiration_store_identity text
  CHECK(expiration_store_identity ~ '^[a-f0-9]{64}$');
GRANT UPDATE(status,expiration_store_identity) ON automatecli.artifacts TO automatecli_control;
GRANT UPDATE(status) ON automatecli.artifact_transfers TO automatecli_control;
GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

CREATE FUNCTION automatecli.prepare_artifact_expiration(skipped uuid[])
RETURNS TABLE(artifact_id uuid,object_key text,sha256 text,bytes bigint,store_identity text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE target record;
BEGIN
  -- Publishers use the same lock while recording approval and effect intent.
  PERFORM 1 FROM automatecli.publication_settings WHERE id=1 FOR UPDATE;
  SELECT c.artifact_id,c.object_key,c.tenant_id,c.workspace_id,c.sha256,c.bytes,a.expiration_store_identity INTO target
    FROM automatecli.artifact_confirmations c
    JOIN automatecli.artifacts a ON (a.tenant_id,a.workspace_id,a.id)=(c.tenant_id,c.workspace_id,c.artifact_id)
    JOIN automatecli.jobs j ON j.id=c.job_id
    JOIN automatecli.job_attempts attempt ON attempt.id=j.current_attempt_id
    WHERE a.status IN ('complete','expiring') AND c.artifact_id<>ALL(skipped)
      AND j.queue_status IN ('completed','failed','cancelled') AND attempt.finished_at IS NOT NULL
      AND greatest(attempt.finished_at,c.confirmed_at)<=clock_timestamp()-interval '30 days'
      AND NOT EXISTS (SELECT 1 FROM automatecli.workspace_deletions d WHERE d.workspace_id=c.workspace_id)
      AND NOT EXISTS (SELECT 1 FROM automatecli.publication_operations p
        WHERE p.tenant_id=c.tenant_id AND p.workspace_id=c.workspace_id AND p.job_id=c.job_id AND p.stage NOT IN ('complete','aborted'))
    ORDER BY (a.status='expiring') DESC,attempt.finished_at,c.artifact_id LIMIT 1 FOR UPDATE OF a SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE automatecli.artifacts a SET status='expiring'
    WHERE (a.tenant_id,a.workspace_id,a.id)=(target.tenant_id,target.workspace_id,target.artifact_id);
  RETURN QUERY SELECT target.artifact_id,target.object_key,target.sha256,target.bytes,target.expiration_store_identity;
END $$;

CREATE FUNCTION automatecli.bind_artifact_expiration_store(selected uuid, identity text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
BEGIN
  IF identity IS NULL OR identity !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid artifact store identity';
  END IF;
  UPDATE automatecli.artifacts a SET expiration_store_identity=identity
    FROM automatecli.artifact_confirmations c WHERE c.artifact_id=selected
      AND (a.tenant_id,a.workspace_id,a.id)=(c.tenant_id,c.workspace_id,c.artifact_id)
      AND a.status='expiring' AND (a.expiration_store_identity IS NULL OR a.expiration_store_identity=identity);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='Artifact expiration store changed'; END IF;
END $$;

CREATE FUNCTION automatecli.finish_artifact_expiration(selected uuid, key text, identity text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE target record;
BEGIN
  PERFORM 1 FROM automatecli.artifact_storage_budget WHERE id=1 FOR UPDATE;
  SELECT c.tenant_id,c.workspace_id,c.transfer_id,c.bytes INTO target
    FROM automatecli.artifact_confirmations c JOIN automatecli.artifacts a
      ON (a.tenant_id,a.workspace_id,a.id)=(c.tenant_id,c.workspace_id,c.artifact_id)
    WHERE c.artifact_id=selected AND c.object_key=key AND a.status='expiring' AND a.expiration_store_identity=identity FOR UPDATE OF a;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE automatecli.artifact_transfers t SET status='cleaned' WHERE t.id=target.transfer_id AND t.direction='upload' AND t.status='complete';
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='The artifact storage reservation changed'; END IF;
  UPDATE automatecli.artifact_storage_budget SET reserved_bytes=reserved_bytes-target.bytes,reserved_files=reserved_files-1 WHERE id=1;
  UPDATE automatecli.artifacts a SET status='expired',expiration_store_identity=NULL
    WHERE (a.tenant_id,a.workspace_id,a.id)=(target.tenant_id,target.workspace_id,selected);
  RETURN true;
END $$;

ALTER FUNCTION automatecli.prepare_artifact_expiration(uuid[]) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.bind_artifact_expiration_store(uuid,text) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.finish_artifact_expiration(uuid,text,text) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.prepare_artifact_expiration(uuid[]),automatecli.bind_artifact_expiration_store(uuid,text),
  automatecli.finish_artifact_expiration(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.prepare_artifact_expiration(uuid[]),automatecli.bind_artifact_expiration_store(uuid,text),
  automatecli.finish_artifact_expiration(uuid,text,text) TO automatecli_artifacts;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
