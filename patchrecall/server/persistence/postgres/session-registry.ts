import type { Pool } from "pg";
import type { AuthPrincipal } from "../../hosted/auth/types";

/** Registers provider-verified sessions through the restricted identity login. */
export class PostgresSessionRegistry {
  constructor(private readonly pool: Pool) {}

  async assertIdentityRole(): Promise<void> {
    const { rows: [row] } = await this.pool.query(`SELECT r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication AS privileged,
      pg_has_role(current_user,'automatecli_identity','MEMBER') AS member,
      EXISTS (SELECT 1 FROM pg_roles other WHERE other.rolname IN ('automatecli_app','automatecli_worker','automatecli_control','automatecli_secrets','automatecli_artifacts','automatecli_publisher','automatecli_meter','automatecli_runner')
        AND pg_has_role(current_user,other.oid,'MEMBER')) AS mixed,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='automatecli' AND c.relkind IN ('r','p','v','m','f')
        AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS reads_tables,
      has_schema_privilege(current_user,'automatecli','CREATE') AS schema_create,
      has_function_privilege(current_user,to_regprocedure('automatecli.register_verified_session(text,text,text,timestamptz)'),'EXECUTE') AS registers
      FROM pg_roles r WHERE r.rolname=current_user`);
    if (!row || row.privileged || !row.member || row.mixed || row.reads_tables || row.schema_create || !row.registers) throw new Error("The hosted identity login is missing or over-privileged.");
  }

  close(): Promise<void> { return this.pool.end(); }

  /** Returns false when the account is not enrolled or disabled, or the session was revoked. */
  async register(principal: AuthPrincipal): Promise<boolean> {
    const { rows: [row] } = await this.pool.query<{ registered: boolean }>(
      "SELECT automatecli.register_verified_session($1,$2,$3,$4) AS registered",
      [principal.issuer, principal.subject, principal.sessionId, principal.expiresAt]);
    return row?.registered === true;
  }
}
