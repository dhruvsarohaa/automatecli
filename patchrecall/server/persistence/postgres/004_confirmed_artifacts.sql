DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='automatecli_artifacts') THEN
    CREATE ROLE automatecli_artifacts NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS(SELECT FROM pg_roles WHERE rolname='automatecli_artifacts' AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR rolcanlogin)) THEN
    RAISE EXCEPTION 'Existing artifact service role has unsafe privileges';
  END IF;
END $$;
GRANT USAGE ON SCHEMA automatecli TO automatecli_artifacts;

-- These additive keys bind transfers to the full existing execution ownership.
ALTER TABLE automatecli.jobs ADD CONSTRAINT artifact_job_scope UNIQUE(tenant_id,workspace_id,project_id,run_id,id);
ALTER TABLE automatecli.job_attempts ADD CONSTRAINT artifact_attempt_lease UNIQUE(tenant_id,workspace_id,job_id,id,worker_id,lease_id,fencing_token);
ALTER TABLE automatecli.artifacts ADD CONSTRAINT confirmed_artifact_metadata UNIQUE(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes);

CREATE TABLE automatecli.artifact_storage_budget (
  id integer PRIMARY KEY CHECK(id=1),
  maximum_bytes bigint NOT NULL DEFAULT 67108864 CHECK(maximum_bytes BETWEEN 1048576 AND 268435456),
  reserved_bytes bigint NOT NULL DEFAULT 0 CHECK(reserved_bytes>=0 AND reserved_bytes<=maximum_bytes),
  maximum_files integer NOT NULL DEFAULT 1024 CHECK(maximum_files BETWEEN 1 AND 10000),
  reserved_files integer NOT NULL DEFAULT 0 CHECK(reserved_files>=0 AND reserved_files<=maximum_files)
);
INSERT INTO automatecli.artifact_storage_budget(id) VALUES(1);
CREATE TABLE automatecli.artifact_transfers (
  id uuid PRIMARY KEY,
  direction text NOT NULL CHECK(direction IN ('upload','download')),
  tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,run_id uuid NOT NULL,
  job_id uuid NOT NULL,attempt_id uuid NOT NULL,artifact_id uuid NOT NULL,
  runner_id text NOT NULL,lease_id uuid NOT NULL,fencing_token bigint NOT NULL CHECK(fencing_token BETWEEN 1 AND 9007199254740991),
  actor_id uuid REFERENCES automatecli.accounts(id),
  token_sha256 text NOT NULL CHECK(token_sha256~'^[a-f0-9]{64}$'),
  object_key text NOT NULL CHECK(object_key~'^blob/[a-f0-9-]{36}$'),
  sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),bytes bigint NOT NULL CHECK(bytes BETWEEN 0 AND 1048576),
  role text NOT NULL CHECK(role IN ('diff','check-log','review-log','integrity-report','security-proof','evidence','answer','diagnostic')),
  media_type text NOT NULL CHECK(octet_length(media_type) BETWEEN 3 AND 128 AND media_type~'^[A-Za-z0-9_.+-]+/[A-Za-z0-9_.+-]+$'),
  idempotency_key text CHECK(octet_length(idempotency_key) BETWEEN 1 AND 128),
  request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'issued' CHECK(status IN ('issued','complete','consumed','revoked','cleaned')),
  expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((direction='upload' AND actor_id IS NULL AND idempotency_key IS NOT NULL) OR (direction='download' AND actor_id IS NOT NULL AND idempotency_key IS NULL)),
  UNIQUE(tenant_id,workspace_id,id),
  UNIQUE(id,tenant_id,workspace_id,project_id,run_id,job_id,attempt_id,artifact_id,runner_id,lease_id,fencing_token,object_key,sha256,bytes,role,media_type),
  UNIQUE(attempt_id,idempotency_key),
  FOREIGN KEY(tenant_id,workspace_id,project_id,run_id,job_id) REFERENCES automatecli.jobs(tenant_id,workspace_id,project_id,run_id,id),
  FOREIGN KEY(tenant_id,workspace_id,job_id,attempt_id,runner_id,lease_id,fencing_token) REFERENCES automatecli.job_attempts(tenant_id,workspace_id,job_id,id,worker_id,lease_id,fencing_token)
);
CREATE TABLE automatecli.artifact_confirmations (
  artifact_id uuid PRIMARY KEY,transfer_id uuid NOT NULL UNIQUE REFERENCES automatecli.artifact_transfers(id),
  tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,run_id uuid NOT NULL,
  job_id uuid NOT NULL,attempt_id uuid NOT NULL,runner_id text NOT NULL,lease_id uuid NOT NULL,fencing_token bigint NOT NULL CHECK(fencing_token BETWEEN 1 AND 9007199254740991),
  object_key text NOT NULL UNIQUE CHECK(object_key~'^blob/[a-f0-9-]{36}$'),
  sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),bytes bigint NOT NULL CHECK(bytes BETWEEN 0 AND 1048576),
  role text NOT NULL,media_type text NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(transfer_id,tenant_id,workspace_id,project_id,run_id,job_id,attempt_id,artifact_id,runner_id,lease_id,fencing_token,object_key,sha256,bytes,role,media_type) REFERENCES automatecli.artifact_transfers(id,tenant_id,workspace_id,project_id,run_id,job_id,attempt_id,artifact_id,runner_id,lease_id,fencing_token,object_key,sha256,bytes,role,media_type),
  FOREIGN KEY(tenant_id,workspace_id,project_id,run_id,artifact_id,object_key,sha256,bytes) REFERENCES automatecli.artifacts(tenant_id,workspace_id,project_id,run_id,id,object_key,sha256,bytes),
  FOREIGN KEY(tenant_id,workspace_id,project_id,run_id,job_id) REFERENCES automatecli.jobs(tenant_id,workspace_id,project_id,run_id,id),
  FOREIGN KEY(tenant_id,workspace_id,job_id,attempt_id,runner_id,lease_id,fencing_token) REFERENCES automatecli.job_attempts(tenant_id,workspace_id,job_id,id,worker_id,lease_id,fencing_token)
);
DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['artifact_storage_budget','artifact_transfers','artifact_confirmations'] LOOP
    EXECUTE format('ALTER TABLE automatecli.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE automatecli.%I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('CREATE POLICY artifact_service ON automatecli.%I TO automatecli_artifacts USING(true) WITH CHECK(true)',table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['jobs','job_attempts','dispatcher_workers','scheduling_settings','artifacts'] LOOP
    EXECUTE format('CREATE POLICY artifact_service ON automatecli.%I TO automatecli_artifacts USING(true) WITH CHECK(true)',table_name);
  END LOOP;
END $$;
CREATE POLICY expired_download_cleanup ON automatecli.artifact_transfers AS RESTRICTIVE FOR DELETE TO automatecli_artifacts USING(direction='download' AND expires_at<=clock_timestamp());
GRANT SELECT ON automatecli.artifact_storage_budget,automatecli.artifact_transfers,automatecli.artifact_confirmations,automatecli.jobs,automatecli.job_attempts,automatecli.dispatcher_workers,automatecli.scheduling_settings,automatecli.artifacts TO automatecli_artifacts;
GRANT INSERT ON automatecli.artifact_transfers,automatecli.artifact_confirmations,automatecli.artifacts TO automatecli_artifacts;
GRANT UPDATE(token_sha256,expires_at,status) ON automatecli.artifact_transfers TO automatecli_artifacts;
GRANT DELETE ON automatecli.artifact_transfers TO automatecli_artifacts;
GRANT UPDATE(reserved_bytes,reserved_files) ON automatecli.artifact_storage_budget TO automatecli_artifacts;
-- FOR UPDATE needs a column grant; id=1 cannot be changed to another value.
GRANT UPDATE(id) ON automatecli.scheduling_settings TO automatecli_artifacts;
GRANT EXECUTE ON FUNCTION automatecli.job_authority_current(uuid),automatecli.worker_authority_current(text),automatecli.authorize_workspace(uuid),automatecli.current_account_id(),automatecli.can_access(uuid,uuid,boolean) TO automatecli_artifacts;

-- The last SQL check occurs at COMMIT, including after deferred/authority waits.
CREATE FUNCTION automatecli.confirmation_grant_live() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,automatecli AS $$
BEGIN
  IF NOT EXISTS(SELECT FROM automatecli.artifact_transfers t JOIN automatecli.jobs j ON j.id=t.job_id JOIN automatecli.job_attempts a ON a.id=j.current_attempt_id
    JOIN automatecli.dispatcher_workers w ON w.id=a.worker_id WHERE t.id=NEW.transfer_id AND t.direction='upload' AND t.status='complete' AND t.expires_at>clock_timestamp()
      AND j.current_attempt_id=t.attempt_id AND j.fencing_token=t.fencing_token AND j.queue_status IN ('leased','running') AND NOT j.cancellation_requested
      AND a.expires_at>clock_timestamp() AND j.deadline_at>clock_timestamp() AND w.revoked_at IS NULL
      AND w.version=j.job_json#>>'{assignment,runnerVersion}' AND w.protocol_version=(j.job_json->>'protocolVersion')::int
      AND automatecli.job_authority_current(j.id) AND automatecli.worker_authority_current(w.id)) THEN
    RAISE EXCEPTION USING ERRCODE='AG001',MESSAGE='Artifact grant or execution authority expired before confirmation commit';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION automatecli.confirmation_grant_live() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.confirmation_grant_live() TO automatecli_artifacts;
CREATE CONSTRAINT TRIGGER confirmation_grant_live AFTER INSERT ON automatecli.artifact_confirmations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION automatecli.confirmation_grant_live();
