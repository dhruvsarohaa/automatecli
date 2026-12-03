DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='automatecli_publisher') THEN
    CREATE ROLE automatecli_publisher NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS(SELECT FROM pg_roles WHERE rolname='automatecli_publisher' AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN RAISE EXCEPTION 'Existing publisher service group has unsafe privileges'; END IF;
END $$;
GRANT USAGE ON SCHEMA automatecli TO automatecli_publisher;
GRANT EXECUTE ON FUNCTION automatecli.current_account_id(),automatecli.can_access(uuid,uuid,boolean),automatecli.authorize_workspace(uuid) TO automatecli_publisher;
ALTER TABLE automatecli.jobs ADD CONSTRAINT publication_job_project UNIQUE(tenant_id,workspace_id,project_id,id);
CREATE TABLE automatecli.publication_settings(id integer PRIMARY KEY CHECK(id=1),next_fence bigint NOT NULL DEFAULT 0 CHECK(next_fence BETWEEN 0 AND 9007199254740991));
INSERT INTO automatecli.publication_settings(id) VALUES(1);
CREATE TABLE automatecli.publication_installations(
 tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,installation_id text NOT NULL CHECK(installation_id~'^[1-9][0-9]{0,19}$'),account_id text NOT NULL CHECK(account_id~'^[1-9][0-9]{0,19}$'),
 repository_ids jsonb NOT NULL CHECK(jsonb_typeof(repository_ids)='array' AND jsonb_array_length(repository_ids) BETWEEN 1 AND 32),private_qualified boolean NOT NULL DEFAULT false,fork_qualified boolean NOT NULL DEFAULT false,
 status text NOT NULL DEFAULT 'active' CHECK(status IN('active','suspended','revoked')),revision bigint NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),
 PRIMARY KEY(tenant_id,workspace_id,installation_id),FOREIGN KEY(tenant_id,workspace_id) REFERENCES automatecli.workspaces(tenant_id,id)
);
CREATE TABLE automatecli.publication_repository_grants(
 tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,id uuid NOT NULL,installation_id text NOT NULL,repository_id text NOT NULL,head_repository_id text NOT NULL,
 status text NOT NULL DEFAULT 'active' CHECK(status IN('active','revoked')),revision bigint NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),snapshot_digest text NOT NULL CHECK(snapshot_digest~'^[a-f0-9]{64}$'),snapshot_json jsonb NOT NULL CHECK(octet_length(snapshot_json::text)<=524288),policy_json jsonb NOT NULL CHECK(octet_length(policy_json::text)<=524288),expires_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,workspace_id,id),UNIQUE(tenant_id,workspace_id,project_id,id),FOREIGN KEY(tenant_id,workspace_id,project_id) REFERENCES automatecli.projects(tenant_id,workspace_id,id),FOREIGN KEY(tenant_id,workspace_id,installation_id) REFERENCES automatecli.publication_installations(tenant_id,workspace_id,installation_id)
);
CREATE TABLE automatecli.publication_previews(
 tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,id uuid NOT NULL,job_id uuid NOT NULL,attempt_id uuid NOT NULL,grant_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES automatecli.accounts(id),
 action text NOT NULL CHECK(action IN('draft-pr','update-pr')),revision bigint NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),grant_revision bigint NOT NULL,target_json jsonb NOT NULL,input_json jsonb NOT NULL,state_digest text NOT NULL CHECK(state_digest~'^[a-f0-9]{64}$'),policy_digest text NOT NULL CHECK(policy_digest~'^[a-f0-9]{64}$'),expires_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,workspace_id,id),UNIQUE(tenant_id,workspace_id,project_id,id),UNIQUE(tenant_id,workspace_id,project_id,id,actor_id),FOREIGN KEY(tenant_id,workspace_id,project_id,grant_id) REFERENCES automatecli.publication_repository_grants(tenant_id,workspace_id,project_id,id),FOREIGN KEY(tenant_id,workspace_id,project_id,job_id) REFERENCES automatecli.jobs(tenant_id,workspace_id,project_id,id),FOREIGN KEY(tenant_id,workspace_id,job_id,attempt_id) REFERENCES automatecli.job_attempts(tenant_id,workspace_id,job_id,id)
);
CREATE TABLE automatecli.publication_approvals(
 tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,id uuid NOT NULL,preview_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES automatecli.accounts(id),approval_json jsonb NOT NULL CHECK(octet_length(approval_json::text)<=65536),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,id),UNIQUE(tenant_id,workspace_id,project_id,id),UNIQUE(tenant_id,workspace_id,project_id,id,actor_id),UNIQUE(tenant_id,workspace_id,preview_id),FOREIGN KEY(tenant_id,workspace_id,project_id,preview_id,actor_id) REFERENCES automatecli.publication_previews(tenant_id,workspace_id,project_id,id,actor_id)
);
CREATE TABLE automatecli.publication_operations(
 tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,id uuid NOT NULL,job_id uuid NOT NULL,attempt_id uuid NOT NULL,grant_id uuid NOT NULL,approval_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES automatecli.accounts(id),
 stage text NOT NULL DEFAULT 'prepared' CHECK(stage IN('prepared','push-intent','branch-confirmed','pr-intent','pr-confirmed','complete','reconciliation-required','aborted')),resume_stage text CHECK(resume_stage IN('prepared','push-intent','branch-confirmed','pr-intent','pr-confirmed','complete')),revision bigint NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),intent_json jsonb NOT NULL CHECK(octet_length(intent_json::text)<=8388608),intent_digest text NOT NULL CHECK(intent_digest~'^[a-f0-9]{64}$'),
 lease_id uuid,worker_id text,fencing_token bigint NOT NULL DEFAULT 0 CHECK(fencing_token BETWEEN 0 AND 9007199254740991),lease_expires_at timestamptz,observation_json jsonb,reason text CHECK(octet_length(reason)<=4000),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,id),UNIQUE(tenant_id,workspace_id,approval_id),FOREIGN KEY(tenant_id,workspace_id,project_id,grant_id) REFERENCES automatecli.publication_repository_grants(tenant_id,workspace_id,project_id,id),FOREIGN KEY(tenant_id,workspace_id,project_id,approval_id,actor_id) REFERENCES automatecli.publication_approvals(tenant_id,workspace_id,project_id,id,actor_id),FOREIGN KEY(tenant_id,workspace_id,project_id,job_id) REFERENCES automatecli.jobs(tenant_id,workspace_id,project_id,id),FOREIGN KEY(tenant_id,workspace_id,job_id,attempt_id) REFERENCES automatecli.job_attempts(tenant_id,workspace_id,job_id,id),
 CHECK((lease_id IS NULL AND worker_id IS NULL AND lease_expires_at IS NULL AND fencing_token=0) OR (lease_id IS NOT NULL AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL AND fencing_token>0))
);
CREATE TABLE automatecli.publication_webhook_deliveries(delivery_id uuid PRIMARY KEY,body_digest text NOT NULL CHECK(body_digest~'^[a-f0-9]{64}$'),event_name text NOT NULL CHECK(octet_length(event_name) BETWEEN 1 AND 128),received_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE automatecli.publication_repository_revocations(
 installation_id text NOT NULL CHECK(installation_id~'^[1-9][0-9]{0,19}$'),repository_id text NOT NULL CHECK(repository_id~'^[1-9][0-9]{0,19}$'),delivery_id uuid NOT NULL REFERENCES automatecli.publication_webhook_deliveries(delivery_id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(installation_id,repository_id)
);
CREATE TABLE automatecli.publication_audit_events(tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,id uuid NOT NULL,actor_id uuid REFERENCES automatecli.accounts(id),action text NOT NULL CHECK(octet_length(action) BETWEEN 1 AND 128),resource_id text NOT NULL CHECK(octet_length(resource_id) BETWEEN 1 AND 128),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(tenant_id,workspace_id,id),FOREIGN KEY(tenant_id,workspace_id) REFERENCES automatecli.workspaces(tenant_id,id));
DO $$ DECLARE table_name text; BEGIN
 FOREACH table_name IN ARRAY ARRAY['publication_settings','publication_installations','publication_repository_grants','publication_previews','publication_approvals','publication_operations','publication_webhook_deliveries','publication_repository_revocations','publication_audit_events'] LOOP
  EXECUTE format('ALTER TABLE automatecli.%I ENABLE ROW LEVEL SECURITY',table_name);EXECUTE format('ALTER TABLE automatecli.%I FORCE ROW LEVEL SECURITY',table_name);EXECUTE format('CREATE POLICY publisher_service ON automatecli.%I TO automatecli_publisher USING(true) WITH CHECK(true)',table_name);
 END LOOP;
 FOREACH table_name IN ARRAY ARRAY['projects','jobs','job_attempts'] LOOP EXECUTE format('CREATE POLICY publisher_read ON automatecli.%I FOR SELECT TO automatecli_publisher USING(true)',table_name); END LOOP;
 FOREACH table_name IN ARRAY ARRAY['publication_installations','publication_repository_grants','publication_previews','publication_approvals','publication_operations','publication_audit_events'] LOOP EXECUTE format('CREATE POLICY publisher_metadata ON automatecli.%I FOR SELECT TO automatecli_app USING(automatecli.can_access(tenant_id,workspace_id,false))',table_name); END LOOP;
END $$;
GRANT SELECT ON automatecli.projects,automatecli.jobs,automatecli.job_attempts TO automatecli_publisher;
GRANT SELECT,INSERT ON automatecli.publication_installations,automatecli.publication_repository_grants,automatecli.publication_previews,automatecli.publication_approvals,automatecli.publication_operations,automatecli.publication_webhook_deliveries,automatecli.publication_repository_revocations,automatecli.publication_audit_events TO automatecli_publisher;
GRANT SELECT,UPDATE(next_fence) ON automatecli.publication_settings TO automatecli_publisher;
GRANT UPDATE(status,revision) ON automatecli.publication_installations TO automatecli_publisher;
GRANT UPDATE(status,revision,head_repository_id,snapshot_digest,snapshot_json,policy_json,expires_at) ON automatecli.publication_repository_grants TO automatecli_publisher;
GRANT UPDATE(revision) ON automatecli.publication_previews TO automatecli_publisher;
GRANT UPDATE(stage,resume_stage,revision,lease_id,worker_id,fencing_token,lease_expires_at,observation_json,reason,updated_at) ON automatecli.publication_operations TO automatecli_publisher;
GRANT SELECT(tenant_id,workspace_id,installation_id,account_id,status,revision) ON automatecli.publication_installations TO automatecli_app;
GRANT SELECT(tenant_id,workspace_id,project_id,id,installation_id,repository_id,head_repository_id,status,revision,expires_at) ON automatecli.publication_repository_grants TO automatecli_app;
GRANT SELECT(tenant_id,workspace_id,project_id,id,job_id,action,revision,expires_at) ON automatecli.publication_previews TO automatecli_app;
GRANT SELECT(tenant_id,workspace_id,project_id,id,preview_id,actor_id,created_at) ON automatecli.publication_approvals TO automatecli_app;
GRANT SELECT(tenant_id,workspace_id,project_id,id,job_id,approval_id,stage,revision,created_at,updated_at) ON automatecli.publication_operations TO automatecli_app;
GRANT SELECT ON automatecli.publication_audit_events TO automatecli_app;
