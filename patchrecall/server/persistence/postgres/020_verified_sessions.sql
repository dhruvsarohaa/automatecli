DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='automatecli_identity') THEN
    CREATE ROLE automatecli_identity NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname='automatecli_identity' AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR rolcanlogin)) THEN
    RAISE EXCEPTION 'Existing identity role has unsafe privileges';
  END IF;
END $$;
GRANT USAGE ON SCHEMA automatecli TO automatecli_identity;
GRANT CREATE ON SCHEMA automatecli TO automatecli_control;
GRANT INSERT ON automatecli.sessions TO automatecli_control;
GRANT UPDATE(expires_at, revoked_at) ON automatecli.sessions TO automatecli_control;

-- Called only by the API's identity login after it has verified a provider token.
-- It never creates accounts or memberships: the account must already be enrolled and enabled.
-- A revoked session stays revoked; a new provider login brings a new session ID.
-- A token that expired in flight is simply not registered. The upper bound allows the
-- one-hour maximum lifetime plus issuer/API/database clock skew.
CREATE FUNCTION automatecli.register_verified_session(selected_issuer text, selected_subject text, selected_session text, token_expires timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
DECLARE selected_account uuid;
BEGIN
  IF selected_issuer IS NULL OR selected_subject IS NULL OR selected_session IS NULL OR token_expires IS NULL
    OR length(selected_session) NOT BETWEEN 1 AND 256
    OR token_expires > clock_timestamp() + interval '65 minutes' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid verified session';
  END IF;
  IF token_expires <= clock_timestamp() THEN RETURN false; END IF;
  SELECT id INTO selected_account FROM automatecli.accounts
    WHERE issuer=selected_issuer AND subject=selected_subject AND disabled_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO automatecli.sessions(account_id, provider_session_id, expires_at)
    VALUES (selected_account, selected_session, token_expires)
  ON CONFLICT (account_id, provider_session_id) DO UPDATE
    SET expires_at=greatest(automatecli.sessions.expires_at, EXCLUDED.expires_at)
    WHERE automatecli.sessions.revoked_at IS NULL;
  RETURN FOUND;
END $$;

-- Sign-out: the application can revoke only the session it is currently authenticated as.
CREATE FUNCTION automatecli.revoke_current_session()
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,automatecli AS $$
  WITH revoked AS (
    UPDATE automatecli.sessions SET revoked_at=clock_timestamp()
    WHERE account_id=automatecli.current_account_id()
      AND provider_session_id=current_setting('automatecli.session_id', true)
      AND revoked_at IS NULL
    RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM revoked)
$$;

ALTER FUNCTION automatecli.register_verified_session(text,text,text,timestamptz) OWNER TO automatecli_control;
ALTER FUNCTION automatecli.revoke_current_session() OWNER TO automatecli_control;
REVOKE ALL ON FUNCTION automatecli.register_verified_session(text,text,text,timestamptz), automatecli.revoke_current_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automatecli.register_verified_session(text,text,text,timestamptz) TO automatecli_identity;
GRANT EXECUTE ON FUNCTION automatecli.revoke_current_session() TO automatecli_app;
REVOKE CREATE ON SCHEMA automatecli FROM automatecli_control;
