import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { AccountAdministrationError, createWorkspace, enrollAccount, listMembers, removeMembership, setAccountDisabled, type MembershipRole } from "./accounts";

const usage = `Usage (with HOSTED_MIGRATION_DATABASE_URL set):
  accounts create-workspace --name "Studio A"
  accounts enroll --issuer https://<tenant>/ --subject "auth0|..." --workspace <id> --role owner|member|viewer
  accounts remove --issuer ... --subject ... --workspace <id>
  accounts disable --issuer ... --subject ...
  accounts enable --issuer ... --subject ...
  accounts list --workspace <id>`;

export function parseArguments(argv: readonly string[]) {
  const [command, ...rest] = argv, options: Record<string, string> = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index], value = rest[index + 1];
    if (!key?.startsWith("--") || value === undefined || value.startsWith("--") || options[key.slice(2)] !== undefined) throw new AccountAdministrationError("Each option needs exactly one value.");
    options[key.slice(2)] = value;
  }
  return { command, options };
}

export async function runAccounts(argv: readonly string[], environment: NodeJS.ProcessEnv, output: (text: string) => void) {
  const { command, options } = parseArguments(argv);
  const allowed: Record<string, string[]> = { "create-workspace": ["name", "tenant-name"], enroll: ["issuer", "subject", "workspace", "role"], remove: ["issuer", "subject", "workspace"],
    disable: ["issuer", "subject"], enable: ["issuer", "subject"], list: ["workspace"] };
  if (!command || !allowed[command] || Object.keys(options).some(key => !allowed[command].includes(key))) throw new AccountAdministrationError(usage);
  const connectionString = environment.HOSTED_MIGRATION_DATABASE_URL;
  if (!connectionString) throw new AccountAdministrationError("Set HOSTED_MIGRATION_DATABASE_URL to the privileged operator connection.");
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 10_000 });
  try {
    const account = { issuer: options.issuer, subject: options.subject };
    const result = command === "create-workspace" ? await createWorkspace(pool, { name: options.name, tenantName: options["tenant-name"] })
      : command === "enroll" ? await enrollAccount(pool, { ...account, workspaceId: options.workspace, role: options.role as MembershipRole })
      : command === "remove" ? await removeMembership(pool, { ...account, workspaceId: options.workspace })
      : command === "list" ? await listMembers(pool, options.workspace)
      : await setAccountDisabled(pool, account, command === "disable");
    output(JSON.stringify(result, null, 2));
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await runAccounts(process.argv.slice(2), process.env, text => console.log(text)); }
  catch (error) {
    console.error(error instanceof AccountAdministrationError ? error.message : "Account administration failed. Check the operator connection.");
    process.exitCode = 1;
  }
}
