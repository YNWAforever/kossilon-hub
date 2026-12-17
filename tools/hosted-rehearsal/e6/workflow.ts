import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

export type Step = {
  name: string;
  check(): Promise<"verified" | "absent">;
  apply(): Promise<unknown>;
  retrySafe?: boolean;
  preExisting?: boolean;
};
export function previewSteps(steps: Step[]) {
  const names = steps.map((s) => s.name);
  if (new Set(names).size !== names.length || names.some((name) => !/^[a-z][a-z -]*$/.test(name)))
    throw Error("Invalid step list");
  return names;
}
export async function withJournalLock<T>(file: string, work: () => Promise<T>) {
  const lock = file + ".lock";
  writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  try {
    return await work();
  } finally {
    unlinkSync(lock);
  }
}
export function writeReceipt(file: string, record: unknown) {
  const temp = file + "." + randomUUID() + ".tmp";
  const descriptor = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(descriptor, JSON.stringify(record, null, 2) + "\n");
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temp, file);
}
export async function runSteps(file: string, identity: string, steps: Step[]) {
  const names = previewSteps(steps);
  await withJournalLock(file, async () => {
    const record = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : { identity, names, completed: [], pending: null };
    if (
      record.identity !== identity ||
      JSON.stringify(record.names) !== JSON.stringify(names) ||
      !Array.isArray(record.completed) ||
      record.completed.some((n: string, i: number) => n !== names[i]) ||
      (record.pending !== null && record.pending !== names[record.completed.length])
    )
      throw Error("Journal identity mismatch");
    const save = () => writeReceipt(file, record);
    save();
    for (const step of steps) {
      try {
        const observed = await step.check();
        if (record.completed.includes(step.name)) {
          if (observed !== "verified") throw Error("Resource missing");
          continue;
        }
        if (observed === "verified" && record.pending !== step.name && !step.preExisting)
          throw Error("Pre-existing resource");
        if (observed === "absent") {
          if (record.pending === step.name && !step.retrySafe)
            throw Error("Indeterminate operation");
          record.pending = step.name;
          save();
          await step.apply();
          if ((await step.check()) !== "verified") throw Error("Write not confirmed");
        }
        record.completed.push(step.name);
        record.pending = null;
        save();
        console.log(`Verified ${step.name}`);
      } catch {
        throw Error(
          `Stopped at ${step.name}. Inspect the scoped resource and journal before resuming.`,
        );
      }
    }
  });
}
export function assertDeployment(
  expected: { projectId: string; name: string; environment: string; origin: string },
  actual: Record<string, unknown>,
  allowLegacyLabel = false,
) {
  const origin = new URL(expected.origin);
  if (
    origin.origin !== expected.origin ||
    origin.protocol !== "https:" ||
    origin.port ||
    !origin.hostname.endsWith(".vercel.app") ||
    actual.projectId !== expected.projectId ||
    actual.name !== expected.name ||
    actual.url !== origin.host ||
    (actual.customEnvironment as { id?: string } | undefined)?.id !== expected.environment ||
    (actual.target !== null &&
      actual.target !== "preview" &&
      !(allowLegacyLabel && actual.target === "production")) ||
    actual.readyState !== "READY" ||
    (actual.crons != null && !(Array.isArray(actual.crons) && actual.crons.length === 0)) ||
    (actual.alias as unknown[] | undefined)?.length
  )
    throw Error("Deployment identity or protection configuration mismatch");
}
export function assertEndpoints(
  expected: { databaseHost: string; branch: string; authIssuer: string },
  input: { database: string; authUrl: string; storage: string },
) {
  const database = new URL(input.database),
    auth = new URL(input.authUrl),
    storage = new URL(input.storage);
  if (
    !["postgres:", "postgresql:"].includes(database.protocol) ||
    database.hostname !== expected.databaseHost ||
    database.pathname !== "/neondb" ||
    database.searchParams.get("sslmode") !== "require" ||
    !/^br-[a-z0-9-]+$/.test(expected.branch) ||
    !/^ep-[a-z0-9-]+\.c-5\.ap-southeast-1\.aws\.neon\.tech$/.test(expected.databaseHost) ||
    auth.protocol !== "https:" ||
    auth.href !== new URL(expected.authIssuer).href ||
    auth.hostname !== expected.databaseHost.replace(".c-5.", ".neonauth.c-5.") ||
    auth.pathname !== "/neondb/auth" ||
    auth.username ||
    auth.password ||
    auth.port ||
    auth.search ||
    auth.hash ||
    storage.origin !== `https://${expected.branch}.storage.c-5.ap-southeast-1.aws.neon.tech` ||
    storage.pathname !== "/" ||
    storage.search ||
    storage.hash ||
    storage.username ||
    storage.password
  )
    throw Error("Neon binding mismatch");
}
