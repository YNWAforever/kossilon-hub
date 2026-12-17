import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { EXPECTED_MIGRATIONS } from "../../src/features/operations/schema-health.ts";
import { bindings, WorkspaceMissing, type Firm, type Provider } from "./model.ts";
import { recoveryWorkspaceFor, type BackupCapture, type BackupProvider } from "./backup-monitor.ts";
import { backupDatabaseSchema, type BackupSnapshot } from "./backups.ts";

// No user-supplied endpoints, SQL, executable paths or provider credentials.
function cli(args: string[], input = "", env = process.env) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      "docker",
      args,
      { env, windowsHide: true, timeout: 45000 },
      (error, out) =>
        error ? reject(Error("Local container operation failed")) : resolve(out.trim()),
    );
    child.stdin?.on("error", () => reject(Error("Local input failed")));
    child.stdin?.end(input);
  });
}
function requireSafe(condition: unknown): asserts condition {
  if (!condition) throw Error("Local workspace check failed");
}
const label = "comsec.e5.fixture";
const recoveryLabel = "comsec.e5.recovery";
const recoveryFirmLabel = "comsec.e5.recovery-firm";
const sha256 = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const sqlFiles = EXPECTED_MIGRATIONS.map((name) => {
  requireSafe(/^[\da-z_]+\.sql$/.test(name));
  return (
    readFileSync(new URL("../../db/migrations/" + name, import.meta.url), "utf8") +
    `\ninsert into schema_migrations(id) values ('${name}');\n`
  );
});
export async function localProvider() {
  requireSafe(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT);
  const endpoint = await cli(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
  requireSafe(
    /^npipe:\/\/\/\/\.\/pipe\/(dockerDesktopLinuxEngine|docker_engine)$/.test(endpoint) ||
      /^unix:\/\/\//.test(endpoint),
  );
  const docker = (args: string[], input?: string, env?: NodeJS.ProcessEnv) =>
    cli(["--host", endpoint, ...args], input, env);
  function dockerBinary(args: string[], input?: Uint8Array, env?: NodeJS.ProcessEnv) {
    return new Promise<Buffer>((resolve, reject) => {
      const child = execFile(
        "docker",
        ["--host", endpoint, ...args],
        {
          env: env ?? process.env,
          windowsHide: true,
          timeout: 90000,
          encoding: "buffer",
          maxBuffer: 32 * 1024 * 1024,
        },
        (error, out) =>
          error
            ? reject(Error("Local backup container operation failed"))
            : resolve(Buffer.from(out)),
      );
      child.stdin?.on("error", () => reject(Error("Local backup input failed")));
      child.stdin?.end(input ? Buffer.from(input) : undefined);
    });
  }
  const image = await docker(["image", "inspect", "postgres:18-alpine", "--format", "{{.Id}}"]);
  requireSafe(/^sha256:[a-f0-9]{64}$/.test(image));
  async function inspect(f: Firm) {
    const name = bindings(f).workspace;
    const id = await docker(["ps", "-aq", "--no-trunc", "--filter", `name=^/${name}$`]);
    if (!id) return null;
    requireSafe(/^[a-f0-9]{64}$/.test(id));
    const [c] = JSON.parse(await docker(["inspect", id]));
    requireSafe(
      c.Id === id &&
        c.Name === "/" + name &&
        c.Image === image &&
        c.Config.Labels[label] === f.id &&
        c.HostConfig.NetworkMode === "none" &&
        !Object.keys(c.HostConfig.PortBindings ?? {}).length &&
        c.Mounts.every((m: { Type: string }) => m.Type === "tmpfs") &&
        c.HostConfig.Tmpfs["/var/lib/postgresql"] &&
        c.HostConfig.Tmpfs["/tmp"] &&
        c.HostConfig.AutoRemove &&
        !c.HostConfig.Privileged,
    );
    return id;
  }
  async function databaseSnapshot(sql: (body: string) => Promise<string>) {
    const ledger = await sql("select id from schema_migrations order by id");
    requireSafe(ledger === EXPECTED_MIGRATIONS.join("\n"));
    const counts = backupDatabaseSchema.parse({
      ...JSON.parse(
        await sql(`select json_build_object(
        'tables',(select count(*)::int from pg_tables where schemaname='public'),
        'migrations',(select count(*)::int from schema_migrations),
        'companies',(select count(*)::int from companies),
        'annualReturns',(select count(*)::int from annual_return_cases),
        'contacts',(select count(*)::int from company_contacts),
        'activeReminders',(select count(*)::int from companies where reminder_activation_id is not null),
        'outbox',(select count(*)::int from notification_outbox))`),
      ),
      ledgerSha256: sha256(ledger),
    });
    return counts;
  }
  async function inspectRecovery(f: Firm, backupId: string) {
    const name = recoveryWorkspaceFor(backupId);
    const id = await docker(["ps", "-aq", "--no-trunc", "--filter", `name=^/${name}$`]);
    if (!id) return null;
    requireSafe(/^[a-f0-9]{64}$/.test(id));
    const [c] = JSON.parse(await docker(["inspect", id]));
    requireSafe(
      c.Id === id &&
        c.Name === "/" + name &&
        c.Image === image &&
        c.Config.Labels[recoveryLabel] === backupId &&
        c.Config.Labels[recoveryFirmLabel] === f.id &&
        c.HostConfig.NetworkMode === "none" &&
        !Object.keys(c.HostConfig.PortBindings ?? {}).length &&
        c.Mounts.every((m: { Type: string }) => m.Type === "tmpfs") &&
        c.HostConfig.Tmpfs["/var/lib/postgresql"] &&
        c.HostConfig.Tmpfs["/tmp"] &&
        c.HostConfig.AutoRemove &&
        !c.HostConfig.Privileged,
    );
    return id;
  }
  async function stopOwnedRecovery(f: Firm, backupId: string) {
    const id = await inspectRecovery(f, backupId);
    if (id) {
      await docker(["stop", "--time", "8", id]);
      requireSafe(!(await inspectRecovery(f, backupId)));
    }
  }
  const createBackup = async (f: Firm, _backupId: string): Promise<BackupCapture> => {
    const b = bindings(f);
    const id = await inspect(f);
    if (!id) throw new WorkspaceMissing();
    const execute = (args: string[]) => docker(["exec", "--user", "postgres", id, ...args]);
    const sql = (body: string) =>
      execute(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-d", b.database, "-c", body]);
    const database = await databaseSnapshot(sql);
    requireSafe(database.companies >= 1 && database.annualReturns >= 1);
    const path = "/tmp/" + b.storage;
    requireSafe((await execute(["stat", "-c", "%a:%U", path])).trim() === "700:postgres");
    const owner = (await execute(["cat", path + "/owner"])).trimEnd();
    requireSafe(owner === f.id);
    const storage = Buffer.from(
      JSON.stringify({ objects: [{ path: "owner", content: owner, sha256: sha256(owner) }] }),
    );
    const archive = await dockerBinary([
      "exec",
      "--user",
      "postgres",
      id,
      "pg_dump",
      "--format=custom",
      "--no-owner",
      "--no-privileges",
      "--dbname",
      b.database,
    ]);
    requireSafe(archive.byteLength > 0);
    return { archive, storage, database };
  };
  const verifyBackup = async (
    f: Firm,
    snapshot: BackupSnapshot,
    archive: Uint8Array,
    storage: Uint8Array,
  ) => {
    requireSafe(
      snapshot.archive &&
        snapshot.database &&
        snapshot.storage &&
        snapshot.archive.sha256 === sha256(archive),
    );
    const inventory = JSON.parse(new TextDecoder().decode(storage));
    requireSafe(inventory.objects.length === snapshot.storage.objects);
    for (const item of inventory.objects)
      requireSafe(
        item.path === "owner" && item.content === f.id && item.sha256 === sha256(item.content),
      );
    const suffix = snapshot.id.replaceAll("-", "").slice(0, 12);
    const recoveryDb = "e5_restore_" + suffix;
    try {
      let id = await inspectRecovery(f, snapshot.id);
      if (!id) {
        const created = await dockerBinary(
          [
            "run",
            "-d",
            "--pull=never",
            "--rm",
            "--network",
            "none",
            "--name",
            recoveryWorkspaceFor(snapshot.id),
            "--label",
            recoveryLabel + "=" + snapshot.id,
            "--label",
            recoveryFirmLabel + "=" + f.id,
            "--tmpfs",
            "/var/lib/postgresql:rw,size=256m",
            "--tmpfs",
            "/tmp:rw,size=16m",
            "--env",
            "POSTGRES_DB=" + recoveryDb,
            "--env",
            "POSTGRES_PASSWORD",
            image,
            "-c",
            "listen_addresses=",
          ],
          undefined,
          { ...process.env, POSTGRES_PASSWORD: randomBytes(32).toString("hex") },
        );
        id = await inspectRecovery(f, snapshot.id);
        requireSafe(id === created.toString().trim());
      }
      const execute = (args: string[], input?: Uint8Array) =>
        dockerBinary(["exec", "-i", "--user", "postgres", id!, ...args], input);
      const sql = async (body: string) =>
        (
          await execute([
            "psql",
            "-X",
            "-qAt",
            "-v",
            "ON_ERROR_STOP=1",
            "-d",
            recoveryDb,
            "-c",
            body,
          ])
        )
          .toString()
          .trim();
      let ready = false;
      for (let i = 0; i < 45; i++) {
        try {
          if (
            (await execute(["cat", "/proc/1/comm"])).toString().trim() === "postgres" &&
            (await sql("select current_database()||':'||current_user")) === recoveryDb + ":postgres"
          ) {
            ready = true;
            break;
          }
        } catch {
          /* Recovery container is still starting. */
        }
        await wait(300);
      }
      requireSafe(ready);
      await execute(
        [
          "sh",
          "-ec",
          'cat > /tmp/restore.dump; pg_restore --no-owner --no-privileges --clean --if-exists --exit-on-error --single-transaction --dbname="$1" /tmp/restore.dump',
          "restore",
          recoveryDb,
        ],
        archive,
      );
      const restored = await databaseSnapshot(sql);
      requireSafe(JSON.stringify(restored) === JSON.stringify(snapshot.database));
      return {
        archiveSha256: sha256(archive),
        storageSha256: sha256(storage),
        database: restored,
        recoveryWorkspace: recoveryWorkspaceFor(snapshot.id),
      };
    } finally {
      await stopOwnedRecovery(f, snapshot.id);
    }
  };
  const backups: BackupProvider = { createBackup, verifyBackup };
  const run: Provider = async (step, f) => {
    const b = bindings(f);
    let id = await inspect(f);
    if (step === "workspace" && !id) {
      const created = await docker(
        [
          "run",
          "-d",
          "--pull=never",
          "--rm",
          "--network",
          "none",
          "--name",
          b.workspace,
          "--label",
          `${label}=${f.id}`,
          "--tmpfs",
          "/var/lib/postgresql:rw,size=256m",
          "--tmpfs",
          "/tmp:rw,size=16m",
          "--env",
          `POSTGRES_DB=${b.database}`,
          "--env",
          "POSTGRES_PASSWORD",
          image,
          "-c",
          "listen_addresses=",
        ],
        "",
        { ...process.env, POSTGRES_PASSWORD: randomBytes(32).toString("hex") },
      );
      id = await inspect(f);
      requireSafe(id === created);
    }
    if (!id) throw new WorkspaceMissing();
    const execute = (args: string[], input?: string) =>
      docker(["exec", "-i", "--user", "postgres", id, ...args], input);
    const sql = (body: string) =>
      execute(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-d", b.database], body + "\n");
    if (step === "workspace") {
      for (let i = 0; i < 45; i++) {
        if (
          (await execute(["cat", "/proc/1/comm"])) === "postgres" &&
          (await sql("select current_database()||':'||current_user")) === b.database + ":postgres"
        )
          return;
        await wait(300);
      }
      throw Error("Database not ready");
    }
    requireSafe((await sql("select current_database()")) === b.database);
    const ledger = async () =>
      requireSafe(
        (await sql("select id from schema_migrations order by id")) ===
          EXPECTED_MIGRATIONS.join("\n"),
      );
    if (step === "schema") {
      if ((await sql("select count(*) from pg_tables where schemaname='public'")) === "0") {
        await sql(
          `begin;create table schema_migrations(id text primary key,applied_at timestamptz not null default now());\n${sqlFiles.join("\n")}\ncommit;`,
        );
      }
      await ledger();
      return;
    }
    const subject = b.issuer + "/staff";
    if (step === "identity") {
      await ledger();
      if ((await sql("select count(*) from teams")) === "0")
        await sql(`begin;
   insert into teams(id,name) values('${f.id}','Fictional team');
   insert into users(id,name,email,role,team_id) values('${f.id}','Fictional operator','${f.id}@example.invalid','Admin','${f.id}');
   insert into staff_profiles(user_id,auth_user_id,role,team_id) values('${f.id}','${subject}','Admin','${f.id}');
   insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id,data_origin)
   values('${f.id}','Fictional ${f.firm}','E5000001','E5000001','2020-01-01','2026-01-01','Fictional','Fictional','${f.id}','${f.id}','fixture');
   insert into annual_return_cases(company_id,return_year,made_up_date,filing_due_date,current_status,owner_id) values('${f.id}',2026,'2026-11-01','2026-12-15','Documents pending','${f.id}');commit;`);
      return;
    }
    const path = "/tmp/" + b.storage;
    if (step === "storage") {
      await execute([
        "sh",
        "-ec",
        'umask 077; if [ ! -e "$1" ]; then mkdir "$1"; fi; test ! -L "$1"; if [ ! -e "$1/owner" ]; then printf %s "$2" > "$1/owner"; fi',
        "storage",
        path,
        f.id,
      ]);
      return;
    }
    await ledger();
    requireSafe(
      (await execute(["stat", "-c", "%a:%U", path])) === "700:postgres" &&
        (await execute(["cat", path + "/owner"])) === f.id,
    );
    const observed = JSON.parse(
      await sql(`select json_build_object(
    'database',current_database(), 'issuer',(select split_part(auth_user_id,'/staff',1) from staff_profiles where active and role='Admin' and user_id='${f.id}' and auth_user_id='${subject}'),
    'companies',(select count(*) from companies), 'activeReminders',(select count(*) from companies where reminder_activation_id is not null),
    'contacts',(select count(*) from company_contacts), 'outbox',(select count(*) from notification_outbox))
    where exists(select 1 from companies c join annual_return_cases a on a.company_id=c.id where c.id='${f.id}' and c.data_origin='fixture' and c.cr_number='E5000001')
    and not exists(select from maintenance_runs) and not exists(select from maintenance_job_runs)`),
    );
    requireSafe(observed.companies === 1);
    return { ...b, ...observed, protected: true, dispatch: false, cron: false };
  };
  async function dispose(f: Firm) {
    const id = await inspect(f);
    if (id) {
      await docker(["stop", "--time", "8", id]);
      requireSafe(!(await inspect(f)));
    }
    const recoveries = await docker([
      "ps",
      "-aq",
      "--filter",
      `label=${recoveryFirmLabel}=${f.id}`,
    ]);
    for (const recoveryId of recoveries.split(/\s+/).filter(Boolean)) {
      requireSafe(/^[a-f0-9]{64}$/.test(recoveryId));
      const [c] = JSON.parse(await docker(["inspect", recoveryId]));
      requireSafe(
        c.Config.Labels[recoveryFirmLabel] === f.id &&
          typeof c.Config.Labels[recoveryLabel] === "string",
      );
      await stopOwnedRecovery(f, c.Config.Labels[recoveryLabel]);
    }
  }
  return { run, dispose, backups };
}
