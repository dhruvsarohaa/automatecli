DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['automatecli_control','automatecli_worker'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',role_name);
    ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname=role_name AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR rolcanlogin)) THEN
      RAISE EXCEPTION 'Existing dispatch role has unsafe privileges';
    END IF;
  END LOOP;
  -- Function ownership must not depend on the migration role bypassing FORCE RLS.
  EXECUTE format('GRANT automatecli_control TO %I',current_user);
END $$;
GRANT USAGE ON SCHEMA automatecli TO automatecli_control,automatecli_worker;
GRANT CREATE ON SCHEMA automatecli TO automatecli_control;

CREATE TABLE automatecli.scheduling_settings (
  id integer PRIMARY KEY CHECK(id=1),
  global_slots integer NOT NULL DEFAULT 2 CHECK(global_slots BETWEEN 1 AND 100),
  global_queue_limit integer NOT NULL DEFAULT 32 CHECK(global_queue_limit BETWEEN 1 AND 10000),
  next_fence bigint NOT NULL DEFAULT 0 CHECK(next_fence BETWEEN 0 AND 9007199254740991),
  heartbeat_seconds integer NOT NULL DEFAULT 15 CHECK(heartbeat_seconds BETWEEN 1 AND 300),
  lease_seconds integer NOT NULL DEFAULT 90 CHECK(lease_seconds BETWEEN 2 AND 600),
  pending_count integer NOT NULL DEFAULT 0 CHECK(pending_count>=0),
  active_count integer NOT NULL DEFAULT 0 CHECK(active_count>=0),
  CHECK(lease_seconds>=heartbeat_seconds*2),
  CHECK(active_count<=global_slots), CHECK(pending_count<=global_queue_limit)
);
INSERT INTO automatecli.scheduling_settings(id) VALUES(1);
CREATE TABLE automatecli.scheduling_tenants (
  tenant_id uuid PRIMARY KEY REFERENCES automatecli.tenants(id),
  max_pending integer NOT NULL DEFAULT 8 CHECK(max_pending BETWEEN 1 AND 1000),
  max_active integer NOT NULL DEFAULT 1 CHECK(max_active BETWEEN 1 AND 100),
  pending_count integer NOT NULL DEFAULT 0 CHECK(pending_count>=0),
  active_count integer NOT NULL DEFAULT 0 CHECK(active_count>=0),
  last_assigned_at timestamptz,
  CHECK(pending_count<=max_pending), CHECK(active_count<=max_active)
);
CREATE TABLE automatecli.dispatcher_workers (
  id text PRIMARY KEY CHECK(id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  version text NOT NULL DEFAULT 'test-1' CHECK(octet_length(version) BETWEEN 1 AND 128),
  protocol_version integer NOT NULL DEFAULT 1 CHECK(protocol_version>0),
  max_active integer NOT NULL DEFAULT 1 CHECK(max_active BETWEEN 1 AND 100),
  active_count integer NOT NULL DEFAULT 0 CHECK(active_count>=0 AND active_count<=max_active),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE automatecli.project_execution_templates (
  tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),
  job_json jsonb NOT NULL CHECK(jsonb_typeof(job_json)='object' AND octet_length(job_json::text)<=1048576),
  authority_json jsonb NOT NULL CHECK(jsonb_typeof(authority_json)='object' AND octet_length(authority_json::text)<=1048576),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY(tenant_id,workspace_id,project_id),
  FOREIGN KEY(tenant_id,workspace_id,project_id) REFERENCES automatecli.projects(tenant_id,workspace_id,id)
);
CREATE TABLE automatecli.jobs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,run_id uuid NOT NULL,
  run_revision bigint NOT NULL CHECK(run_revision BETWEEN 0 AND 9007199254740991),
  template_revision bigint NOT NULL CHECK(template_revision BETWEEN 0 AND 9007199254740991),
  admitted_by uuid NOT NULL REFERENCES automatecli.accounts(id),
  admitted_session_id text NOT NULL CHECK(octet_length(admitted_session_id) BETWEEN 1 AND 256),
  idempotency_key text NOT NULL CHECK(octet_length(idempotency_key) BETWEEN 1 AND 128),
  request_digest text NOT NULL CHECK(request_digest ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=32768),
  execution_mode text NOT NULL CHECK(execution_mode='local'),
  queue_status text NOT NULL DEFAULT 'queued' CHECK(queue_status IN ('queued','leased','running','cancel_requested','reconciliation_required','completed','failed','cancelled')),
  revision bigint NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),
  deadline_seconds integer NOT NULL CHECK(deadline_seconds BETWEEN 1 AND 2700),
  deadline_at timestamptz NOT NULL,
  max_attempts integer NOT NULL DEFAULT 2 CHECK(max_attempts BETWEEN 1 AND 2),
  attempt_count integer NOT NULL DEFAULT 1 CHECK(attempt_count BETWEEN 1 AND 2 AND attempt_count<=max_attempts),
  fencing_token bigint NOT NULL DEFAULT 0 CHECK(fencing_token BETWEEN 0 AND 9007199254740991),
  last_sequence integer NOT NULL DEFAULT 0 CHECK(last_sequence BETWEEN 0 AND 10000),
  event_cursor bigint NOT NULL DEFAULT 0 CHECK(event_cursor BETWEEN 0 AND 9007199254740991),
  current_attempt_id uuid NOT NULL,
  workflow_phase text CHECK(workflow_phase IN ('prepare','diagnose','recall','plan','edit','validate','review','remember')),
  cancellation_requested boolean NOT NULL DEFAULT false,
  retry_authorized boolean NOT NULL DEFAULT false,
  reconciliation_reason text CHECK(octet_length(reconciliation_reason)<=4000),
  job_json jsonb NOT NULL CHECK(jsonb_typeof(job_json)='object' AND octet_length(job_json::text)<=1048576),
  authority_json jsonb NOT NULL CHECK(jsonb_typeof(authority_json)='object' AND octet_length(authority_json::text)<=1048576),
  state_json jsonb NOT NULL CHECK(jsonb_typeof(state_json)='object' AND octet_length(state_json::text)<=8388608),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,workspace_id,id),
  UNIQUE(tenant_id,workspace_id,run_id),
  UNIQUE(tenant_id,workspace_id,idempotency_key),
  FOREIGN KEY(tenant_id,workspace_id,project_id,run_id) REFERENCES automatecli.runs(tenant_id,workspace_id,project_id,id)
);
CREATE INDEX jobs_ready ON automatecli.jobs(queue_status,tenant_id,created_at,id);
CREATE TABLE automatecli.job_attempts (
  id uuid PRIMARY KEY,tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,job_id uuid NOT NULL,
  number integer NOT NULL CHECK(number BETWEEN 1 AND 2),
  worker_id text NOT NULL REFERENCES automatecli.dispatcher_workers(id),
  lease_id uuid UNIQUE,
  fencing_token bigint NOT NULL DEFAULT 0 CHECK(fencing_token BETWEEN 0 AND 9007199254740991),
  issued_at timestamptz,expires_at timestamptz,last_heartbeat_at timestamptz,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','leased','running','reconciliation_required','completed','failed','cancelled','expired','reconciled')),
  reconciliation_reason text CHECK(octet_length(reconciliation_reason)<=4000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),finished_at timestamptz,
  UNIQUE(tenant_id,workspace_id,job_id,id),UNIQUE(job_id,number),
  FOREIGN KEY(tenant_id,workspace_id,job_id) REFERENCES automatecli.jobs(tenant_id,workspace_id,id),
  CHECK((lease_id IS NULL AND issued_at IS NULL AND expires_at IS NULL AND fencing_token=0) OR (lease_id IS NOT NULL AND issued_at IS NOT NULL AND expires_at>issued_at AND fencing_token>0))
);
ALTER TABLE automatecli.jobs ADD CONSTRAINT current_attempt_owner FOREIGN KEY(tenant_id,workspace_id,id,current_attempt_id)
  REFERENCES automatecli.job_attempts(tenant_id,workspace_id,job_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX job_attempt_expiry ON automatecli.job_attempts(expires_at) WHERE status IN ('leased','running');
CREATE TABLE automatecli.job_reservations (
  id uuid PRIMARY KEY,tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,job_id uuid NOT NULL,attempt_id uuid NOT NULL,
  worker_id text NOT NULL REFERENCES automatecli.dispatcher_workers(id),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','held','released')),
  held_at timestamptz,released_at timestamptz,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(job_id),
  FOREIGN KEY(tenant_id,workspace_id,job_id,attempt_id) REFERENCES automatecli.job_attempts(tenant_id,workspace_id,job_id,id)
);
CREATE TABLE automatecli.job_events (
  id uuid PRIMARY KEY,tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,job_id uuid NOT NULL,attempt_id uuid NOT NULL,
  sequence integer NOT NULL CHECK(sequence BETWEEN 1 AND 10000),
  cursor bigint NOT NULL CHECK(cursor BETWEEN 1 AND 9007199254740991),
  dedup_id text NOT NULL CHECK(dedup_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
  digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=524288),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(job_id,cursor),UNIQUE(attempt_id,sequence),UNIQUE(attempt_id,dedup_id),
  FOREIGN KEY(tenant_id,workspace_id,job_id,attempt_id) REFERENCES automatecli.job_attempts(tenant_id,workspace_id,job_id,id)
);
CREATE TABLE automatecli.dispatch_outbox (
  id uuid PRIMARY KEY,tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,job_id uuid NOT NULL,
  topic text NOT NULL CHECK(octet_length(topic) BETWEEN 1 AND 128),
  message_key text NOT NULL CHECK(octet_length(message_key) BETWEEN 1 AND 256),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=524288),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,delivery_count integer NOT NULL DEFAULT 0 CHECK(delivery_count>=0),
  delivery_lease_id uuid,delivery_expires_at timestamptz,
  UNIQUE(job_id,message_key),
  FOREIGN KEY(tenant_id,workspace_id,job_id) REFERENCES automatecli.jobs(tenant_id,workspace_id,id)
);
CREATE INDEX outbox_pending ON automatecli.dispatch_outbox(available_at,created_at,id) WHERE delivered_at IS NULL;

-- Control functions have explicit policies, even when owned by a non-superuser.
DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['scheduling_settings','scheduling_tenants','dispatcher_workers','project_execution_templates','jobs','job_attempts','job_reservations','job_events','dispatch_outbox'] LOOP
    EXECUTE format('ALTER TABLE automatecli.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE automatecli.%I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('CREATE POLICY dispatch_control ON automatecli.%I TO automatecli_control USING (true) WITH CHECK (true)',table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['jobs','job_attempts','job_reservations','job_events','dispatch_outbox','project_execution_templates'] LOOP
    EXECUTE format('CREATE POLICY dispatch_app_read ON automatecli.%I FOR SELECT TO automatecli_app USING (automatecli.can_access(tenant_id,workspace_id,false))',table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['scheduling_settings','scheduling_tenants','dispatcher_workers','project_execution_templates','jobs','job_attempts','job_reservations','job_events','dispatch_outbox'] LOOP
    EXECUTE format('CREATE POLICY dispatch_worker ON automatecli.%I TO automatecli_worker USING (true) WITH CHECK (true)',table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['accounts','sessions','memberships','runs','tenants','workspaces','projects'] LOOP
    EXECUTE format('CREATE POLICY queue_control ON automatecli.%I TO automatecli_control USING (true) WITH CHECK (true)',table_name);
  END LOOP;
END $$;
GRANT SELECT ON automatecli.jobs,automatecli.job_attempts,automatecli.job_reservations,automatecli.job_events,automatecli.dispatch_outbox,automatecli.project_execution_templates TO automatecli_app;
GRANT SELECT ON automatecli.scheduling_settings,automatecli.scheduling_tenants,automatecli.dispatcher_workers,automatecli.project_execution_templates,automatecli.jobs,automatecli.job_attempts,automatecli.job_reservations,automatecli.job_events,automatecli.dispatch_outbox TO automatecli_worker;
GRANT UPDATE(next_fence,active_count,pending_count) ON automatecli.scheduling_settings TO automatecli_worker;
GRANT UPDATE(active_count,pending_count,last_assigned_at) ON automatecli.scheduling_tenants TO automatecli_worker;
GRANT UPDATE(active_count) ON automatecli.dispatcher_workers TO automatecli_worker;
GRANT UPDATE(queue_status,revision,fencing_token,last_sequence,event_cursor,current_attempt_id,workflow_phase,cancellation_requested,retry_authorized,reconciliation_reason,attempt_count,job_json,authority_json,state_json,updated_at) ON automatecli.jobs TO automatecli_worker;
GRANT INSERT,UPDATE ON automatecli.job_attempts,automatecli.job_reservations,automatecli.dispatch_outbox TO automatecli_worker;
GRANT INSERT ON automatecli.job_events TO automatecli_worker;
GRANT SELECT,INSERT,UPDATE ON automatecli.scheduling_settings,automatecli.scheduling_tenants,automatecli.dispatcher_workers,automatecli.project_execution_templates,automatecli.jobs,automatecli.job_attempts,automatecli.job_reservations,automatecli.job_events,automatecli.dispatch_outbox TO automatecli_control;
GRANT SELECT ON automatecli.accounts,automatecli.sessions,automatecli.memberships,automatecli.runs,automatecli.tenants,automatecli.workspaces,automatecli.projects TO automatecli_control;
GRANT UPDATE(id) ON automatecli.accounts TO automatecli_control;
GRANT UPDATE(provider_session_id) ON automatecli.sessions TO automatecli_control;
GRANT UPDATE(role) ON automatecli.memberships TO automatecli_control;
GRANT UPDATE(task) ON automatecli.runs TO automatecli_control;
GRANT UPDATE(revision) ON automatecli.project_execution_templates TO automatecli_control;
GRANT EXECUTE ON FUNCTION automatecli.current_account_id(),automatecli.can_access(uuid,uuid,boolean),automatecli.authorize_workspace(uuid) TO automatecli_control;

CREATE FUNCTION automatecli.lock_scheduling_settings() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
BEGIN
  IF NOT pg_has_role(session_user,'automatecli_worker','MEMBER') AND NOT automatecli.can_access(
    NULLIF(current_setting('automatecli.tenant_id',true),'')::uuid,NULLIF(current_setting('automatecli.workspace_id',true),'')::uuid,true
  ) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current scheduling authority is required'; END IF;
  PERFORM 1 FROM automatecli.scheduling_settings WHERE id=1 FOR UPDATE;
END $$;
CREATE FUNCTION automatecli.worker_authority_current(worker text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE result text;
BEGIN
  SELECT w.id INTO result FROM automatecli.dispatcher_workers w WHERE w.id=worker AND w.revoked_at IS NULL FOR SHARE;
  RETURN result IS NOT NULL;
END $$;
CREATE FUNCTION automatecli.job_authority_current(job uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE result uuid;
BEGIN
  SELECT j.id INTO result FROM automatecli.jobs j
    JOIN automatecli.accounts a ON a.id=j.admitted_by
    JOIN automatecli.sessions s ON s.account_id=a.id AND s.provider_session_id=j.admitted_session_id
    JOIN automatecli.memberships m ON m.account_id=a.id AND m.tenant_id=j.tenant_id AND m.workspace_id=j.workspace_id
    JOIN automatecli.project_execution_templates t ON t.tenant_id=j.tenant_id AND t.workspace_id=j.workspace_id AND t.project_id=j.project_id
    WHERE j.id=job AND a.disabled_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND m.revoked_at IS NULL AND m.role IN ('owner','member') AND t.enabled AND t.revision=j.template_revision
    FOR SHARE OF a,s,m,t;
  RETURN result IS NOT NULL;
END $$;
ALTER FUNCTION automatecli.lock_scheduling_settings() OWNER TO automatecli_control;
ALTER FUNCTION automatecli.worker_authority_current(text) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.job_authority_current(uuid) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.lock_scheduling_settings(),automatecli.worker_authority_current(text),automatecli.job_authority_current(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.lock_scheduling_settings() TO automatecli_app,automatecli_worker;
GRANT EXECUTE ON FUNCTION automatecli.worker_authority_current(text),automatecli.job_authority_current(uuid) TO automatecli_worker;

CREATE FUNCTION automatecli.submit_job(
  requested_run uuid,expected_revision bigint,key text,mode text,deadline_seconds integer,max_attempts integer,request_digest text,
  sealed_job jsonb,sealed_authority jsonb,sealed_state jsonb
) RETURNS SETOF automatecli.jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE
  selected_workspace uuid; selected_tenant uuid; actor uuid;
  found_job automatecli.jobs%ROWTYPE; source_run automatecli.runs%ROWTYPE; template automatecli.project_execution_templates%ROWTYPE;
  global_limits automatecli.scheduling_settings%ROWTYPE; tenant_limits automatecli.scheduling_tenants%ROWTYPE;
  job_id uuid; attempt_id uuid; reservation_id uuid; deadline timestamptz;
BEGIN
  selected_workspace := NULLIF(current_setting('automatecli.workspace_id',true),'')::uuid;
  SELECT a.account_id,a.tenant_id INTO actor,selected_tenant FROM automatecli.authorize_workspace(selected_workspace) a;
  IF actor IS NULL OR NOT automatecli.can_access(selected_tenant,selected_workspace,true) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace writer authority is required'; END IF;
  IF mode IS DISTINCT FROM 'local' THEN RAISE EXCEPTION USING ERRCODE='EM001',MESSAGE='Execution mode is unavailable'; END IF;
  IF key IS NULL OR octet_length(key) NOT BETWEEN 1 AND 128 OR request_digest IS NULL OR request_digest !~ '^[a-f0-9]{64}$'
    OR expected_revision IS NULL OR expected_revision<0 OR deadline_seconds IS NULL OR deadline_seconds NOT BETWEEN 1 AND 2700 OR max_attempts IS NULL OR max_attempts NOT BETWEEN 1 AND 2 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid scheduling request';
  END IF;
  SELECT * INTO global_limits FROM automatecli.scheduling_settings WHERE id=1 FOR UPDATE;
  SELECT * INTO found_job FROM automatecli.jobs j WHERE j.tenant_id=selected_tenant AND j.workspace_id=selected_workspace AND j.idempotency_key=key;
  IF FOUND THEN
    IF found_job.request_digest<>request_digest THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Idempotency key identifies another request'; END IF;
    RETURN NEXT found_job; RETURN;
  END IF;
  INSERT INTO automatecli.scheduling_tenants(tenant_id) VALUES(selected_tenant) ON CONFLICT(tenant_id) DO NOTHING;
  SELECT * INTO tenant_limits FROM automatecli.scheduling_tenants WHERE tenant_id=selected_tenant FOR UPDATE;
  IF global_limits.pending_count>=global_limits.global_queue_limit OR tenant_limits.pending_count>=tenant_limits.max_pending THEN
    RAISE EXCEPTION USING ERRCODE='QL001',MESSAGE='Pending execution capacity is full';
  END IF;
  SELECT * INTO source_run FROM automatecli.runs r WHERE r.tenant_id=selected_tenant AND r.workspace_id=selected_workspace AND r.id=requested_run FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='Run is unavailable in this workspace'; END IF;
  IF source_run.revision<>expected_revision OR source_run.status<>'draft' THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Run changed before admission'; END IF;
  IF EXISTS(SELECT 1 FROM automatecli.jobs j WHERE j.tenant_id=selected_tenant AND j.workspace_id=selected_workspace AND j.run_id=requested_run) THEN
    RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Run already has a logical job';
  END IF;
  SELECT * INTO template FROM automatecli.project_execution_templates t WHERE t.tenant_id=selected_tenant AND t.workspace_id=selected_workspace AND t.project_id=source_run.project_id AND t.enabled FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='EC001',MESSAGE='Execution configuration is required'; END IF;
  IF jsonb_typeof(sealed_job)<>'object' OR jsonb_typeof(sealed_authority)<>'object' OR jsonb_typeof(sealed_state)<>'object'
    OR sealed_job#>>'{scope,tenantId}' IS DISTINCT FROM selected_tenant::text
    OR sealed_job#>>'{scope,workspaceId}' IS DISTINCT FROM selected_workspace::text
    OR sealed_job#>>'{scope,projectId}' IS DISTINCT FROM source_run.project_id::text
    OR sealed_job#>>'{scope,runId}' IS DISTINCT FROM requested_run::text
    OR sealed_job#>>'{task,text}' IS DISTINCT FROM source_run.task
    OR sealed_job#>>'{assignment,mode}' IS DISTINCT FROM 'local'
    OR sealed_job#>>'{snapshot,source,kind}' IS DISTINCT FROM 'local'
    OR sealed_job#>>'{settings,modelRoute,provider}' IS DISTINCT FROM 'ollama'
    OR sealed_job#>>'{budget,maxCostMicrounits}' IS DISTINCT FROM '0'
    OR sealed_job->'secretReferences' IS DISTINCT FROM '[]'::jsonb OR sealed_job->'inputArtifacts' IS DISTINCT FROM '[]'::jsonb
    OR sealed_job->'assignment' IS DISTINCT FROM template.job_json->'assignment'
    OR sealed_job->'snapshot' IS DISTINCT FROM template.job_json->'snapshot'
    OR sealed_job->'settings' IS DISTINCT FROM template.job_json->'settings'
    OR sealed_job->'policy' IS DISTINCT FROM template.job_json->'policy'
    OR sealed_job->'permittedPaths' IS DISTINCT FROM template.job_json->'permittedPaths'
    OR (sealed_job-ARRAY['scope','task','createdAt','deadlineAt','budget']) IS DISTINCT FROM (template.job_json-ARRAY['scope','task','createdAt','deadlineAt','budget'])
    OR ((sealed_job->'task')-'text') IS DISTINCT FROM ((template.job_json->'task')-'text')
    OR ((sealed_job->'budget')-'reservationId') IS DISTINCT FROM ((template.job_json->'budget')-'reservationId')
    OR (sealed_authority-ARRAY['scope','jobDigest','reservationId']) IS DISTINCT FROM (template.authority_json-ARRAY['scope','jobDigest','reservationId'])
    OR sealed_authority->'scope' IS DISTINCT FROM sealed_job->'scope'
    OR sealed_authority->>'reservationId' IS DISTINCT FROM sealed_job#>>'{budget,reservationId}'
    OR sealed_state->'job' IS DISTINCT FROM sealed_job OR sealed_state->>'lifecycle' IS DISTINCT FROM 'queued'
    OR sealed_state->>'jobDigest' IS DISTINCT FROM sealed_authority->>'jobDigest'
    OR sealed_state->>'revision' IS DISTINCT FROM '0' OR sealed_state->'lease' IS DISTINCT FROM 'null'::jsonb
    OR sealed_state->>'lastSequence' IS DISTINCT FROM '0' OR sealed_state->'receipts' IS DISTINCT FROM '[]'::jsonb
    OR sealed_state->'artifacts' IS DISTINCT FROM '[]'::jsonb OR sealed_state->'archivedAttempts' IS DISTINCT FROM '[]'::jsonb
    OR sealed_state->'verification' IS DISTINCT FROM '{"status":"pending","reasonCodes":["evidence-missing"]}'::jsonb
    OR sealed_state ? 'evidence' OR sealed_state ? 'progress'
    OR (sealed_state-ARRAY['protocolVersion','job','jobDigest','revision','lifecycle','verification','lease','lastSequence','receipts','artifacts','archivedAttempts']) IS DISTINCT FROM '{}'::jsonb
    OR sealed_state->>'protocolVersion' IS DISTINCT FROM sealed_job->>'protocolVersion'
    OR (sealed_job#>>'{settings,maxAttempts}')::integer<>max_attempts THEN
    RAISE EXCEPTION USING ERRCODE='EC001',MESSAGE='Execution template or immutable job authority changed';
  END IF;
  IF NOT automatecli.worker_authority_current(sealed_job#>>'{assignment,runnerId}') OR NOT EXISTS(
    SELECT 1 FROM automatecli.dispatcher_workers w WHERE w.id=sealed_job#>>'{assignment,runnerId}'
      AND w.version=sealed_job#>>'{assignment,runnerVersion}' AND w.protocol_version=(sealed_job->>'protocolVersion')::integer
  ) THEN RAISE EXCEPTION USING ERRCODE='EC001',MESSAGE='Compatible local worker configuration is required'; END IF;
  attempt_id := (sealed_job#>>'{scope,attemptId}')::uuid;
  reservation_id := (sealed_job#>>'{budget,reservationId}')::uuid;
  IF sealed_job->'scope' IS DISTINCT FROM jsonb_build_object('tenantId',selected_tenant,'workspaceId',selected_workspace,'projectId',source_run.project_id,'runId',requested_run,'attemptId',attempt_id) THEN
    RAISE EXCEPTION USING ERRCODE='EC001',MESSAGE='Job scope is not derived from the authenticated run';
  END IF;
  deadline := (sealed_job->>'deadlineAt')::timestamptz;
  IF deadline<=clock_timestamp() OR deadline>clock_timestamp()+make_interval(secs=>deadline_seconds+1)
    OR (sealed_job->>'createdAt')::timestamptz>clock_timestamp()+interval '1 second' OR deadline<=(sealed_job->>'createdAt')::timestamptz
    OR deadline>(sealed_job->>'createdAt')::timestamptz+make_interval(secs=>deadline_seconds)
    OR deadline_seconds>(sealed_job#>>'{settings,limits,maxRuntimeSeconds}')::integer THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Immutable job deadline is invalid';
  END IF;
  job_id := gen_random_uuid();
  INSERT INTO automatecli.jobs(id,tenant_id,workspace_id,project_id,run_id,run_revision,template_revision,admitted_by,admitted_session_id,idempotency_key,request_digest,snapshot,execution_mode,deadline_seconds,deadline_at,max_attempts,current_attempt_id,job_json,authority_json,state_json)
    VALUES(job_id,selected_tenant,selected_workspace,source_run.project_id,requested_run,source_run.revision,template.revision,actor,current_setting('automatecli.session_id'),key,request_digest,
      jsonb_build_object('id',source_run.id,'tenantId',source_run.tenant_id,'workspaceId',source_run.workspace_id,'projectId',source_run.project_id,'task',source_run.task,'status',source_run.status,'revision',source_run.revision,'createdAt',source_run.created_at,'updatedAt',source_run.updated_at),
      mode,deadline_seconds,deadline,max_attempts,attempt_id,sealed_job,sealed_authority,sealed_state) RETURNING * INTO found_job;
  INSERT INTO automatecli.job_attempts(id,tenant_id,workspace_id,job_id,number,worker_id) VALUES(attempt_id,selected_tenant,selected_workspace,job_id,1,sealed_job#>>'{assignment,runnerId}');
  INSERT INTO automatecli.job_reservations(id,tenant_id,workspace_id,job_id,attempt_id,worker_id) VALUES(reservation_id,selected_tenant,selected_workspace,job_id,attempt_id,sealed_job#>>'{assignment,runnerId}');
  UPDATE automatecli.scheduling_settings SET pending_count=pending_count+1 WHERE id=1;
  UPDATE automatecli.scheduling_tenants SET pending_count=pending_count+1 WHERE tenant_id=selected_tenant;
  INSERT INTO automatecli.dispatch_outbox(id,tenant_id,workspace_id,job_id,topic,message_key,payload)
    VALUES(gen_random_uuid(),selected_tenant,selected_workspace,job_id,'job-admitted','admission',jsonb_build_object('jobId',job_id,'attemptId',attempt_id,'revision',0));
  RETURN NEXT found_job;
END $$;

CREATE FUNCTION automatecli.cancel_job(requested_job uuid,expected_revision bigint) RETURNS SETOF automatecli.jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE found_job automatecli.jobs%ROWTYPE; selected_tenant uuid; selected_workspace uuid; actor uuid; reservation automatecli.job_reservations%ROWTYPE;
BEGIN
  IF expected_revision IS NULL OR expected_revision<0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Expected job revision is required'; END IF;
  selected_workspace := NULLIF(current_setting('automatecli.workspace_id',true),'')::uuid;
  SELECT a.account_id,a.tenant_id INTO actor,selected_tenant FROM automatecli.authorize_workspace(selected_workspace) a;
  IF actor IS NULL OR NOT automatecli.can_access(selected_tenant,selected_workspace,true) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace writer authority is required'; END IF;
  PERFORM automatecli.lock_scheduling_settings();
  PERFORM 1 FROM automatecli.scheduling_tenants WHERE tenant_id=selected_tenant FOR UPDATE;
  SELECT * INTO found_job FROM automatecli.jobs j WHERE j.id=requested_job AND j.tenant_id=selected_tenant AND j.workspace_id=selected_workspace FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='Job is unavailable in this workspace'; END IF;
  IF found_job.revision<>expected_revision THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Job changed before cancellation'; END IF;
  IF found_job.queue_status IN ('completed','failed','cancelled') OR found_job.cancellation_requested THEN RETURN NEXT found_job; RETURN; END IF;
  SELECT * INTO reservation FROM automatecli.job_reservations WHERE job_id=requested_job FOR UPDATE;
  IF reservation.state='pending' AND found_job.queue_status='queued' AND NOT found_job.retry_authorized THEN
    UPDATE automatecli.jobs SET queue_status='cancelled',cancellation_requested=true,revision=revision+1,updated_at=clock_timestamp(),
      state_json=jsonb_set(jsonb_set(jsonb_set(state_json,'{lifecycle}','"cancelled"'::jsonb),'{verification}','{"status":"blocked","reasonCodes":["cancelled-by-user"]}'::jsonb),'{revision}',to_jsonb((state_json->>'revision')::bigint+1)) WHERE id=requested_job RETURNING * INTO found_job;
    UPDATE automatecli.job_attempts SET status='cancelled',finished_at=clock_timestamp() WHERE id=found_job.current_attempt_id;
    UPDATE automatecli.job_reservations SET state='released',released_at=clock_timestamp() WHERE job_id=requested_job;
    UPDATE automatecli.scheduling_settings SET pending_count=pending_count-1 WHERE id=1;
    UPDATE automatecli.scheduling_tenants SET pending_count=pending_count-1 WHERE tenant_id=selected_tenant;
  ELSE
    -- Cancellation requests do not prove that an already assigned executor stopped.
    UPDATE automatecli.jobs SET queue_status=CASE WHEN queue_status='reconciliation_required' THEN 'reconciliation_required' ELSE 'cancel_requested' END,
      cancellation_requested=true,retry_authorized=false,revision=revision+1,updated_at=clock_timestamp() WHERE id=requested_job RETURNING * INTO found_job;
  END IF;
  INSERT INTO automatecli.dispatch_outbox(id,tenant_id,workspace_id,job_id,topic,message_key,payload)
    VALUES(gen_random_uuid(),selected_tenant,selected_workspace,requested_job,'cancel-requested','cancel:'||found_job.revision,jsonb_build_object('jobId',requested_job,'revision',found_job.revision,'queueStatus',found_job.queue_status));
  RETURN NEXT found_job;
END $$;
ALTER FUNCTION automatecli.submit_job(uuid,bigint,text,text,integer,integer,text,jsonb,jsonb,jsonb) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.cancel_job(uuid,bigint) OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.submit_job(uuid,bigint,text,text,integer,integer,text,jsonb,jsonb,jsonb),automatecli.cancel_job(uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.submit_job(uuid,bigint,text,text,integer,integer,text,jsonb,jsonb,jsonb),automatecli.cancel_job(uuid,bigint) TO automatecli_app;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
