DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'automatecli_app') THEN
    CREATE ROLE automatecli_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'automatecli_app' AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN
    RAISE EXCEPTION 'Existing automatecli_app role has unsafe privileges';
  END IF;
END $$;
CREATE SCHEMA automatecli;
REVOKE ALL ON SCHEMA automatecli FROM PUBLIC;
GRANT USAGE ON SCHEMA automatecli TO automatecli_app;

CREATE TABLE automatecli.accounts (
  id uuid PRIMARY KEY,
  issuer text NOT NULL CHECK (length(issuer) BETWEEN 1 AND 2048),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 256),
  disabled_at timestamptz,
  UNIQUE (issuer, subject)
);
CREATE TABLE automatecli.tenants (id uuid PRIMARY KEY, name text NOT NULL);
CREATE TABLE automatecli.workspaces (
  tenant_id uuid NOT NULL REFERENCES automatecli.tenants(id),
  id uuid PRIMARY KEY,
  name text NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE TABLE automatecli.memberships (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES automatecli.accounts(id),
  role text NOT NULL CHECK (role IN ('owner', 'member', 'viewer')),
  revoked_at timestamptz,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  PRIMARY KEY (tenant_id, workspace_id, account_id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES automatecli.workspaces(tenant_id, id)
);
CREATE TABLE automatecli.sessions (
  account_id uuid NOT NULL REFERENCES automatecli.accounts(id),
  provider_session_id text NOT NULL CHECK (length(provider_session_id) BETWEEN 1 AND 256),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (account_id, provider_session_id)
);
CREATE TABLE automatecli.projects (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (octet_length(description) <= 4000),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0 AND revision <= 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES automatecli.workspaces(tenant_id, id)
);
CREATE TABLE automatecli.runs (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  id uuid NOT NULL,
  task text NOT NULL CHECK (octet_length(task) BETWEEN 1 AND 12000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'cancelled')),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0 AND revision <= 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, workspace_id, project_id, id),
  FOREIGN KEY (tenant_id, workspace_id, project_id) REFERENCES automatecli.projects(tenant_id, workspace_id, id)
);
CREATE TABLE automatecli.artifacts (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  run_id uuid NOT NULL,
  id uuid NOT NULL,
  object_key text NOT NULL CHECK (octet_length(object_key) BETWEEN 1 AND 1024),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  bytes bigint NOT NULL CHECK (bytes BETWEEN 0 AND 67108864),
  status text NOT NULL CHECK (status IN ('pending', 'complete')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, id),
  UNIQUE (object_key),
  FOREIGN KEY (tenant_id, workspace_id, project_id, run_id) REFERENCES automatecli.runs(tenant_id, workspace_id, project_id, id)
);
CREATE TABLE automatecli.audit_events (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES automatecli.accounts(id),
  action text NOT NULL,
  resource_type text NOT NULL CHECK (resource_type IN ('project', 'run')),
  resource_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 0 AND revision <= 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES automatecli.workspaces(tenant_id, id)
);
CREATE INDEX runs_project ON automatecli.runs(tenant_id, workspace_id, project_id, created_at, id);
CREATE INDEX audit_workspace ON automatecli.audit_events(tenant_id, workspace_id, created_at, id);

-- These fixed owner functions inspect private identity rows; tenant tables still
-- FORCE RLS. Application SQL cannot write accounts, sessions or memberships.
CREATE FUNCTION automatecli.current_account_id() RETURNS uuid
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog, automatecli AS $$
  SELECT a.id FROM automatecli.accounts a JOIN automatecli.sessions s ON s.account_id = a.id
  WHERE a.issuer = current_setting('automatecli.issuer', true)
    AND a.subject = current_setting('automatecli.subject', true)
    AND s.provider_session_id = current_setting('automatecli.session_id', true)
    AND a.disabled_at IS NULL AND s.revoked_at IS NULL AND s.expires_at > statement_timestamp()
    AND NULLIF(current_setting('automatecli.principal_expires', true), '')::timestamptz > statement_timestamp()
$$;
CREATE FUNCTION automatecli.can_access(t uuid, w uuid, writing boolean) RETURNS boolean
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog, automatecli AS $$
  SELECT COALESCE(t::text = current_setting('automatecli.tenant_id', true)
    AND w::text = current_setting('automatecli.workspace_id', true)
    AND EXISTS (SELECT 1 FROM automatecli.memberships m WHERE m.tenant_id = t AND m.workspace_id = w
      AND m.account_id = automatecli.current_account_id() AND m.revoked_at IS NULL
      AND (NOT writing OR m.role IN ('owner', 'member'))), false)
$$;
CREATE FUNCTION automatecli.authorize_workspace(selected uuid)
RETURNS TABLE(account_id uuid, tenant_id uuid, workspace_id uuid, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, automatecli AS $$
BEGIN
  RETURN QUERY SELECT a.id, m.tenant_id, m.workspace_id, m.role
    FROM automatecli.accounts a
    JOIN automatecli.sessions s ON s.account_id = a.id
    JOIN automatecli.memberships m ON m.account_id = a.id
    WHERE a.issuer = current_setting('automatecli.issuer', true)
      AND a.subject = current_setting('automatecli.subject', true)
      AND s.provider_session_id = current_setting('automatecli.session_id', true)
      AND a.disabled_at IS NULL AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
      AND NULLIF(current_setting('automatecli.principal_expires', true), '')::timestamptz > clock_timestamp()
      AND m.workspace_id = selected AND m.revoked_at IS NULL
    FOR SHARE OF a, s, m;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA automatecli FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.current_account_id(), automatecli.can_access(uuid, uuid, boolean), automatecli.authorize_workspace(uuid) TO automatecli_app;

ALTER TABLE automatecli.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE automatecli.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE automatecli.memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_account ON automatecli.accounts FOR SELECT TO automatecli_app USING (id = automatecli.current_account_id());
CREATE POLICY own_session ON automatecli.sessions FOR SELECT TO automatecli_app USING (account_id = automatecli.current_account_id());
CREATE POLICY own_membership ON automatecli.memberships FOR SELECT TO automatecli_app USING (account_id = automatecli.current_account_id() AND revoked_at IS NULL);
GRANT SELECT ON automatecli.accounts, automatecli.sessions, automatecli.memberships TO automatecli_app;

DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['projects', 'runs', 'artifacts', 'audit_events'] LOOP
    EXECUTE format('ALTER TABLE automatecli.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE automatecli.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_read ON automatecli.%I FOR SELECT TO automatecli_app USING (automatecli.can_access(tenant_id, workspace_id, false))', table_name);
  END LOOP;
END $$;
CREATE POLICY project_insert ON automatecli.projects FOR INSERT TO automatecli_app WITH CHECK (automatecli.can_access(tenant_id, workspace_id, true));
CREATE POLICY project_update ON automatecli.projects FOR UPDATE TO automatecli_app USING (automatecli.can_access(tenant_id, workspace_id, true)) WITH CHECK (automatecli.can_access(tenant_id, workspace_id, true));
CREATE POLICY run_insert ON automatecli.runs FOR INSERT TO automatecli_app WITH CHECK (automatecli.can_access(tenant_id, workspace_id, true));
CREATE POLICY run_update ON automatecli.runs FOR UPDATE TO automatecli_app USING (automatecli.can_access(tenant_id, workspace_id, true)) WITH CHECK (automatecli.can_access(tenant_id, workspace_id, true));
CREATE POLICY audit_insert ON automatecli.audit_events FOR INSERT TO automatecli_app WITH CHECK (actor_id = automatecli.current_account_id() AND automatecli.can_access(tenant_id, workspace_id, true));
GRANT SELECT, INSERT ON automatecli.projects, automatecli.runs, automatecli.audit_events TO automatecli_app;
GRANT UPDATE (name, description, revision, updated_at) ON automatecli.projects TO automatecli_app;
GRANT UPDATE (task, status, revision, updated_at) ON automatecli.runs TO automatecli_app;
GRANT SELECT ON automatecli.artifacts TO automatecli_app;
