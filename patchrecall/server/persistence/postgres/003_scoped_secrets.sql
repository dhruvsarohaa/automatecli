DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='automatecli_secrets') THEN
    CREATE ROLE automatecli_secrets NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname='automatecli_secrets' AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN
    RAISE EXCEPTION 'Existing automatecli_secrets role has unsafe privileges';
  END IF;
END $$;
GRANT USAGE ON SCHEMA automatecli TO automatecli_secrets;
GRANT EXECUTE ON FUNCTION automatecli.current_account_id(),automatecli.can_access(uuid,uuid,boolean),automatecli.authorize_workspace(uuid) TO automatecli_secrets;

CREATE TABLE automatecli.secrets (
  tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,id uuid NOT NULL,
  name text NOT NULL CHECK(octet_length(name) BETWEEN 1 AND 160 AND name !~ '[[:cntrl:]]'),
  purpose text NOT NULL CHECK(purpose IN ('model','repository','check')),
  current_version bigint NOT NULL CHECK(current_version BETWEEN 1 AND 9007199254740991),
  revision bigint NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),
  revoked_at timestamptz,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,workspace_id,id),UNIQUE(tenant_id,workspace_id,project_id,id),UNIQUE(tenant_id,workspace_id,project_id,name),
  FOREIGN KEY(tenant_id,workspace_id,project_id) REFERENCES automatecli.projects(tenant_id,workspace_id,id)
);
CREATE TABLE automatecli.secret_versions (
  tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,project_id uuid NOT NULL,secret_id uuid NOT NULL,
  version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
  algorithm text NOT NULL CHECK(algorithm='aes-256-gcm-v1'),key_id text NOT NULL CHECK(octet_length(key_id) BETWEEN 1 AND 1024 AND key_id !~ '[[:cntrl:]]'),
  wrapped_key bytea NOT NULL CHECK(octet_length(wrapped_key) BETWEEN 1 AND 65536),
  nonce bytea NOT NULL CHECK(octet_length(nonce)=12),tag bytea NOT NULL CHECK(octet_length(tag)=16),
  ciphertext bytea NOT NULL CHECK(octet_length(ciphertext) BETWEEN 1 AND 16384),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,workspace_id,secret_id,version),
  FOREIGN KEY(tenant_id,workspace_id,project_id,secret_id) REFERENCES automatecli.secrets(tenant_id,workspace_id,project_id,id)
);
ALTER TABLE automatecli.secrets ADD CONSTRAINT secret_current_version_fk FOREIGN KEY(tenant_id,workspace_id,id,current_version)
  REFERENCES automatecli.secret_versions(tenant_id,workspace_id,secret_id,version) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE automatecli.secret_audit_events (
  tenant_id uuid NOT NULL,workspace_id uuid NOT NULL,id uuid NOT NULL,secret_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES automatecli.accounts(id),
  action text NOT NULL CHECK(action IN ('secret.created','secret.rotated','secret.revoked')),
  version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),revision bigint NOT NULL CHECK(revision BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(tenant_id,workspace_id,id),
  FOREIGN KEY(tenant_id,workspace_id,secret_id) REFERENCES automatecli.secrets(tenant_id,workspace_id,id)
);

CREATE FUNCTION automatecli.guard_secret_transition() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,automatecli AS $$
BEGIN
  IF ROW(NEW.tenant_id,NEW.workspace_id,NEW.project_id,NEW.id,NEW.name,NEW.purpose,NEW.created_at)
      IS DISTINCT FROM ROW(OLD.tenant_id,OLD.workspace_id,OLD.project_id,OLD.id,OLD.name,OLD.purpose,OLD.created_at)
    OR NEW.revision<>OLD.revision+1 OR OLD.revoked_at IS NOT NULL
    OR NEW.current_version NOT IN (OLD.current_version,OLD.current_version+1)
    OR (NEW.current_version=OLD.current_version AND NEW.revoked_at IS NULL)
    OR (NEW.current_version<>OLD.current_version AND NEW.revoked_at IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid immutable secret transition';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION automatecli.guard_secret_transition() FROM PUBLIC;
CREATE TRIGGER secret_transition BEFORE UPDATE ON automatecli.secrets FOR EACH ROW EXECUTE FUNCTION automatecli.guard_secret_transition();

ALTER TABLE automatecli.secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE automatecli.secrets FORCE ROW LEVEL SECURITY;
ALTER TABLE automatecli.secret_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE automatecli.secret_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE automatecli.secret_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE automatecli.secret_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY secrets_metadata_read ON automatecli.secrets FOR SELECT TO automatecli_app,automatecli_secrets USING(automatecli.can_access(tenant_id,workspace_id,false));
CREATE POLICY secrets_service_insert ON automatecli.secrets FOR INSERT TO automatecli_secrets WITH CHECK(automatecli.can_access(tenant_id,workspace_id,true));
CREATE POLICY secrets_service_update ON automatecli.secrets FOR UPDATE TO automatecli_secrets USING(automatecli.can_access(tenant_id,workspace_id,true)) WITH CHECK(automatecli.can_access(tenant_id,workspace_id,true));
CREATE POLICY secrets_version_read ON automatecli.secret_versions FOR SELECT TO automatecli_secrets USING(automatecli.can_access(tenant_id,workspace_id,true));
CREATE POLICY secrets_version_insert ON automatecli.secret_versions FOR INSERT TO automatecli_secrets WITH CHECK(automatecli.can_access(tenant_id,workspace_id,true));
CREATE POLICY secrets_audit_read ON automatecli.secret_audit_events FOR SELECT TO automatecli_app,automatecli_secrets USING(automatecli.can_access(tenant_id,workspace_id,false));
CREATE POLICY secrets_audit_insert ON automatecli.secret_audit_events FOR INSERT TO automatecli_secrets WITH CHECK(actor_id=automatecli.current_account_id() AND automatecli.can_access(tenant_id,workspace_id,true));
CREATE POLICY secrets_project_read ON automatecli.projects FOR SELECT TO automatecli_secrets USING(automatecli.can_access(tenant_id,workspace_id,false));
GRANT SELECT ON automatecli.secrets,automatecli.secret_audit_events TO automatecli_app;
GRANT SELECT ON automatecli.secrets,automatecli.secret_versions,automatecli.secret_audit_events,automatecli.projects TO automatecli_secrets;
GRANT INSERT ON automatecli.secrets,automatecli.secret_versions,automatecli.secret_audit_events TO automatecli_secrets;
GRANT UPDATE(current_version,revision,revoked_at,updated_at) ON automatecli.secrets TO automatecli_secrets;
