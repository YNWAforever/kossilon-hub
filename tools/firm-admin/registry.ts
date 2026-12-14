import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  command,
  recordSchema,
  steps,
  verified,
  WorkspaceMissing,
  type Firm,
  type Provider,
} from "./model.ts";
import { changePlanRank, newSubscription, type Subscription } from "./subscriptions.ts";
import { demoPlans } from "../../src/features/saas-demo/plans.ts";

export class SubscriptionConflict extends Error {}

// A single local operator process owns this registry. A separate SQLite lock
// survives neither a crash nor an orderly shutdown. Each transition commits
// independently so a new process can resume work at the last checkpoint.
export class Registry {
  private lock: DatabaseSync;
  private db: DatabaseSync;
  private closed = false;
  private pending?: Promise<void>;
  private now: () => Date;
  constructor(root: string, options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
    this.lock = new DatabaseSync(join(root, "worker.sqlite"));
    try {
      this.lock.exec("begin exclusive");
      this.db = new DatabaseSync(join(root, "registry.sqlite"));
      this.db.exec(
        "create table if not exists firms (id text primary key, firm text unique not null, record text not null)",
      );
    } catch {
      this.lock.close();
      throw Error("Cannot open registry. Check the directory and other running consoles.");
    }
  }
  close() {
    if (!this.closed) {
      this.db.close();
      this.lock.close();
      this.closed = true;
    }
  }
  list(): Firm[] {
    return this.db
      .prepare("select * from firms order by rowid")
      .all()
      .map((row) => {
        const f = recordSchema.parse(JSON.parse(String(row.record)));
        if (row.id !== f.id || row.firm !== f.firm) throw Error("Registry identity mismatch");
        if (f.status === "ready") verified(f, f.receipt);
        if (f.status === "ready" && !f.receipt) throw Error("Missing verified usage");
        return f;
      });
  }
  private save(f: Firm, event?: Firm["history"][number]["event"]) {
    if (event)
      f.history.push({ at: new Date().toISOString(), step: f.step, attempt: f.attempt, event });
    this.db
      .prepare(
        "insert into firms values(?,?,?) on conflict(id) do update set record=excluded.record",
      )
      .run(f.id, f.firm, JSON.stringify(f));
    return f;
  }
  recheckReady() {
    for (const f of this.list())
      if (f.status === "ready") this.submit({ action: "verify", id: f.id, attempt: f.attempt });
  }
  markDisposed(id: string) {
    const f = this.list().find((item) => item.id === id);
    if (!f) throw Error("Unknown firm");
    if (f.history.at(-1)?.event === "disposed") return;
    f.status = "blocked";
    f.step = "workspace";
    f.receipt = null;
    this.save(f, "disposed");
  }
  submit(raw: unknown) {
    const input = command.parse(raw);
    if (input.action === "create") {
      const existing = this.list().find((f) => f.firm === input.firm);
      if (existing) {
        if (existing.plan !== input.plan) throw Error("Duplicate firm");
        return existing;
      }
      return this.save(
        {
          id: randomUUID(),
          firm: input.firm,
          plan: input.plan,
          attempt: 1,
          step: steps[0],
          status: "queued",
          history: [],
          receipt: null,
          subscription: newSubscription(input.plan, this.now()),
        },
        "create",
      );
    }
    if (input.action !== "retry" && input.action !== "verify")
      return this.changeSubscription(input);
    const job = this.list().find((f) => f.id === input.id);
    if (
      !job ||
      job.attempt !== input.attempt ||
      job.status !== (input.action === "retry" ? "blocked" : "ready")
    )
      throw Error("Stale job");
    job.attempt++;
    job.status = "queued";
    job.receipt = null;
    return this.save(job, input.action);
  }
  private changeSubscription(input: {
    action: "activate" | "suspend" | "resume" | "cancel" | "changePlan";
    id: string;
    revision: number;
    plan?: Firm["plan"];
  }) {
    const job = this.list().find((f) => f.id === input.id);
    if (
      !job ||
      job.status !== "ready" ||
      !job.receipt ||
      job.subscription.revision !== input.revision
    )
      throw new SubscriptionConflict("Subscription is not ready or changed");
    const sub = job.subscription;
    const at = this.now().toISOString();
    const record = (
      status: Subscription["status"],
      event: Subscription["history"][number]["event"],
      nextPlan: typeof job.plan,
      previousPlan: typeof job.plan | null = null,
    ) => {
      sub.history.push({
        at,
        event,
        from: sub.status,
        to: status,
        plan: nextPlan,
        previousPlan,
      });
      sub.revision++;
      sub.status = status;
      job.plan = nextPlan;
      return this.save(job);
    };
    switch (input.action) {
      case "activate":
        if (sub.status !== "trialing") throw new SubscriptionConflict("Cannot activate");
        sub.suspendedFrom = null;
        return record("active", "activated", job.plan);
      case "suspend":
        if (sub.status !== "trialing" && sub.status !== "active")
          throw new SubscriptionConflict("Cannot suspend");
        sub.suspendedFrom = sub.status;
        return record("suspended", "suspended", job.plan);
      case "resume": {
        if (sub.status !== "suspended" || !sub.suspendedFrom)
          throw new SubscriptionConflict("Cannot resume");
        const previous = sub.suspendedFrom;
        sub.suspendedFrom = null;
        return record(previous, "resumed", job.plan);
      }
      case "cancel":
        if (sub.status === "cancelled") throw new SubscriptionConflict("Already cancelled");
        sub.suspendedFrom = null;
        return record("cancelled", "cancelled", job.plan);
      case "changePlan": {
        if (!input.plan) throw new SubscriptionConflict("Missing plan");
        const direction = changePlanRank(job.plan, input.plan);
        if (sub.status === "cancelled" || !direction || direction === "same")
          throw new SubscriptionConflict("Plan cannot change");
        if (direction === "downgrade" && job.receipt.companies > demoPlans[input.plan].limit)
          throw new SubscriptionConflict("Verified usage exceeds target plan");
        const previous = job.plan;
        return record(sub.status, "plan_changed", input.plan, previous);
      }
    }
  }
  drain(provider: Provider) {
    if (!this.pending)
      this.pending = this.work(provider).finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
  private async work(provider: Provider) {
    for (;;) {
      const f = this.list().find((job) => job.status === "queued" || job.status === "running");
      if (!f) return;
      f.status = "running";
      this.save(f);
      try {
        const result = await provider(f.step, structuredClone(f));
        if (f.step === "verify") {
          f.receipt = verified(f, result);
          f.status = "ready";
        }
      } catch (error) {
        // Never copy exceptions or provider output into the operator-visible log.
        if (error instanceof WorkspaceMissing) {
          this.markDisposed(f.id);
          continue;
        }
        f.status = "blocked";
        this.save(f, "failed");
        continue;
      }
      f.history.push({
        at: new Date().toISOString(),
        attempt: f.attempt,
        step: f.step,
        event: "passed",
      });
      if (f.status === "running") f.step = steps[steps.indexOf(f.step) + 1];
      this.save(f);
    }
  }
}
