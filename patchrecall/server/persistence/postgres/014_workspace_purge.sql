ALTER TABLE automatecli.workspace_deletions ADD COLUMN local_purged_at timestamptz,
  ADD COLUMN purge_store_identity text CHECK(purge_store_identity ~ '^[a-f0-9]{64}$');
GRANT UPDATE(local_purged_at,purge_store_identity) ON automatecli.workspace_deletions TO automatecli_control;
GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

-- These permissions belong to the non-login control role. The application
-- receives only the requester-facing status function below.
DO $$ DECLARE relation text; BEGIN
  FOREACH relation IN ARRAY ARRAY[
    'publication_operations','publication_approvals','publication_previews','publication_repository_grants',
    'publication_installations','publication_audit_events','usage_operations','usage_reservations',
    'artifact_confirmations','artifact_transfers','artifacts','dispatch_outbox','job_events','job_reservations',
    'job_attempts','jobs','project_execution_templates','secret_audit_events','secret_versions','secrets',
    'audit_events','runner_devices','runs','projects','memberships','workspaces','dispatcher_workers'
  ] LOOP
    EXECUTE format('CREATE POLICY lifecycle_control ON automatecli.%I TO automatecli_control USING (true) WITH CHECK (true)',relation);
    EXECUTE format('GRANT SELECT,DELETE ON automatecli.%I TO automatecli_control',relation);
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['publication_settings','artifact_storage_budget'] LOOP
    EXECUTE format('CREATE POLICY lifecycle_control ON automatecli.%I TO automatecli_control USING (true) WITH CHECK (true)',relation);
    EXECUTE format('GRANT SELECT,UPDATE(id) ON automatecli.%I TO automatecli_control',relation);
  END LOOP;
END $$;
GRANT UPDATE(reserved_bytes,reserved_files) ON automatecli.artifact_storage_budget TO automatecli_control;

CREATE FUNCTION automatecli.workspace_purge_status(selected uuid)
RETURNS text LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,automatecli AS $$
  SELECT CASE WHEN local_purged_at IS NULL THEN 'purge_pending' ELSE 'local_purge_complete' END
    FROM automatecli.workspace_deletions d
    WHERE d.workspace_id=selected AND selected::text=current_setting('automatecli.workspace_id',true)
      AND d.requested_by=automatecli.current_account_id()
$$;

CREATE FUNCTION automatecli.prepare_workspace_purge(selected uuid)
RETURNS TABLE(tenant_id uuid,object_keys text[],complete_keys text[],already_purged boolean,store_identity text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE tombstone automatecli.workspace_deletions%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(193870126,hashtext(selected::text));
  SELECT d.* INTO tombstone FROM automatecli.workspace_deletions d WHERE d.workspace_id=selected FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='No deletion request for that workspace'; END IF;
  IF tombstone.local_purged_at IS NOT NULL THEN
    RETURN QUERY SELECT tombstone.tenant_id,ARRAY[]::text[],ARRAY[]::text[],true,tombstone.purge_store_identity;
    RETURN;
  END IF;
  PERFORM 1 FROM automatecli.scheduling_settings WHERE id=1 FOR UPDATE;
  PERFORM 1 FROM automatecli.publication_settings WHERE id=1 FOR UPDATE;
  PERFORM 1 FROM automatecli.artifact_storage_budget WHERE id=1 FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM automatecli.workspaces w WHERE w.id=selected AND w.tenant_id=tombstone.tenant_id)
    OR EXISTS (SELECT 1 FROM automatecli.memberships m WHERE m.workspace_id=selected AND m.revoked_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='The workspace must have an active deletion fence';
  END IF;
  IF EXISTS (SELECT 1 FROM automatecli.jobs j WHERE j.workspace_id=selected AND j.queue_status NOT IN ('completed','failed','cancelled'))
    OR EXISTS (SELECT 1 FROM automatecli.job_reservations r WHERE r.workspace_id=selected AND r.state<>'released')
    OR EXISTS (SELECT 1 FROM automatecli.job_attempts a WHERE a.workspace_id=selected AND a.status NOT IN ('completed','failed','cancelled','reconciled'))
    OR EXISTS (SELECT 1 FROM automatecli.publication_installations p WHERE p.workspace_id=selected)
    OR EXISTS (SELECT 1 FROM automatecli.usage_operations u WHERE u.workspace_id=selected AND u.outcome='unknown')
    OR EXISTS (SELECT 1 FROM automatecli.usage_reservations u WHERE u.workspace_id=selected AND u.exposure_microunits>0) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='Execution, publication or billing still needs lifecycle reconciliation';
  END IF;
  RETURN QUERY
    WITH owned AS (
      SELECT a.object_key FROM automatecli.artifacts a WHERE a.workspace_id=selected
      UNION SELECT t.object_key FROM automatecli.artifact_transfers t WHERE t.workspace_id=selected AND t.direction='upload'
    ) SELECT tombstone.tenant_id,ARRAY(SELECT k.object_key FROM owned k ORDER BY k.object_key),
      ARRAY(SELECT c.object_key FROM automatecli.artifact_confirmations c WHERE c.workspace_id=selected ORDER BY c.object_key),false,tombstone.purge_store_identity
      WHERE NOT EXISTS (SELECT 1 FROM owned k
        WHERE k.object_key !~ '^blob/[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
          OR EXISTS (SELECT 1 FROM automatecli.artifacts a WHERE a.object_key=k.object_key AND a.workspace_id<>selected)
          OR EXISTS (SELECT 1 FROM automatecli.artifact_transfers t WHERE t.object_key=k.object_key AND t.workspace_id<>selected));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='Artifact storage ownership is ambiguous'; END IF;
END $$;

CREATE FUNCTION automatecli.bind_workspace_purge_store(selected uuid, identity text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
BEGIN
  IF identity IS NULL OR identity !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid artifact store identity';
  END IF;
  PERFORM pg_advisory_xact_lock(193870126,hashtext(selected::text));
  UPDATE automatecli.workspace_deletions d SET purge_store_identity=identity WHERE d.workspace_id=selected
    AND d.local_purged_at IS NULL AND (d.purge_store_identity IS NULL OR d.purge_store_identity=identity);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='The artifact store identity changed'; END IF;
END $$;

CREATE FUNCTION automatecli.finish_workspace_purge(selected uuid, removed_keys text[])
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE target record; purge_time timestamptz; relation text;
BEGIN
  SELECT * INTO STRICT target FROM automatecli.prepare_workspace_purge(selected);
  IF target.already_purged THEN
    RETURN (SELECT d.local_purged_at FROM automatecli.workspace_deletions d WHERE d.workspace_id=selected);
  END IF;
  IF target.object_keys IS DISTINCT FROM removed_keys OR (cardinality(removed_keys)>0 AND target.store_identity IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='Verified file removal differs from the workspace inventory';
  END IF;
  UPDATE automatecli.artifact_storage_budget SET
    reserved_bytes=reserved_bytes-charged.bytes,reserved_files=reserved_files-charged.files
  FROM (SELECT coalesce(sum(t.bytes),0) AS bytes,count(*)::integer AS files FROM automatecli.artifact_transfers t
    WHERE t.tenant_id=target.tenant_id AND t.workspace_id=selected AND t.direction='upload' AND t.status<>'cleaned') charged
  WHERE id=1;
  FOREACH relation IN ARRAY ARRAY[
    'publication_operations','publication_approvals','publication_previews','publication_repository_grants',
    'publication_installations','publication_audit_events','usage_operations','usage_reservations',
    'artifact_confirmations','artifact_transfers','artifacts','dispatch_outbox','job_events','job_reservations',
    'job_attempts','jobs','project_execution_templates','secret_audit_events','secret_versions','secrets','audit_events'
  ] LOOP
    EXECUTE format('DELETE FROM automatecli.%I WHERE tenant_id=$1 AND workspace_id=$2',relation) USING target.tenant_id,selected;
  END LOOP;
  DELETE FROM automatecli.dispatcher_workers w USING automatecli.runner_devices d
    WHERE d.tenant_id=target.tenant_id AND d.workspace_id=selected AND w.id=d.id::text
      AND NOT EXISTS (SELECT 1 FROM automatecli.job_attempts a WHERE a.worker_id=w.id)
      AND NOT EXISTS (SELECT 1 FROM automatecli.job_reservations r WHERE r.worker_id=w.id)
      AND NOT EXISTS (SELECT 1 FROM automatecli.project_execution_templates t WHERE t.job_json#>>'{assignment,runnerId}'=w.id);
  DELETE FROM automatecli.runner_devices d WHERE d.tenant_id=target.tenant_id AND d.workspace_id=selected;
  DELETE FROM automatecli.runs r WHERE r.tenant_id=target.tenant_id AND r.workspace_id=selected;
  DELETE FROM automatecli.projects p WHERE p.tenant_id=target.tenant_id AND p.workspace_id=selected;
  DELETE FROM automatecli.memberships m WHERE m.tenant_id=target.tenant_id AND m.workspace_id=selected;
  DELETE FROM automatecli.workspaces w WHERE w.tenant_id=target.tenant_id AND w.id=selected;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='Workspace removal was not confirmed'; END IF;
  UPDATE automatecli.workspace_deletions d SET local_purged_at=clock_timestamp(),purge_store_identity=NULL WHERE d.workspace_id=selected
    RETURNING d.local_purged_at INTO purge_time;
  RETURN purge_time;
END $$;

ALTER FUNCTION automatecli.workspace_purge_status(uuid) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.prepare_workspace_purge(uuid) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.bind_workspace_purge_store(uuid,text) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.finish_workspace_purge(uuid,text[]) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.workspace_purge_status(uuid),automatecli.prepare_workspace_purge(uuid),automatecli.bind_workspace_purge_store(uuid,text),
  automatecli.finish_workspace_purge(uuid,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.workspace_purge_status(uuid) TO automatecli_app;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
