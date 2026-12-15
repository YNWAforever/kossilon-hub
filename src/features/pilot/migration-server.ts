import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  digestGuidedMigrationSource,
  guidedMigrationSource,
  readGuidedMigrationRows,
} from "./migration";
import type { GuidedMigrationPreview } from "./migration";
import type { GuidedMigrationResult } from "./migration-repository";

const token = z.string().regex(/^[a-f0-9]{64}$/);
const previewInput = z.object({ source: guidedMigrationSource }).strict();
const applyInput = z
  .object({
    source: guidedMigrationSource,
    selected: z
      .array(z.number().int().positive())
      .min(1)
      .max(500)
      .refine((lines) => new Set(lines).size === lines.length),
    token,
    confirmed: z.literal(true),
  })
  .strict();

const context = createServerOnlyFn(async () => {
  const [
    { getRequest, setResponseHeader },
    { requireStaffActor },
    { currentDataMode },
    { currentProviderMode },
    { createGuidedMigrationRepository },
  ] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("@/features/auth/neon-auth-server"),
    import("@/features/runtime/data-mode"),
    import("@/server/provider-mode"),
    import("./migration-repository"),
  ]);
  setResponseHeader("Cache-Control", "private, no-store");
  const actor = await requireStaffActor(getRequest());
  if (
    !actor.active ||
    !actor.userId ||
    actor.role !== "Admin" ||
    currentDataMode() !== "production" ||
    currentProviderMode() !== "live"
  )
    throw new Error("Forbidden");
  return { actor, repo: createGuidedMigrationRepository() };
});

async function sourceFingerprint(source: { paste: string } | { workbook: string }) {
  return digestGuidedMigrationSource("paste" in source ? source.paste : source.workbook);
}

export const previewGuidedMigration = createServerFn({ method: "POST" })
  .validator(previewInput)
  .handler(async ({ data }): Promise<GuidedMigrationPreview | null> => {
    try {
      const { actor, repo } = await context();
      const rows = await readGuidedMigrationRows(data.source);
      return await repo.preview(actor, rows);
    } catch {
      return null;
    }
  });

export const applyGuidedMigration = createServerFn({ method: "POST" })
  .validator(applyInput)
  .handler(async ({ data }): Promise<GuidedMigrationResult | null> => {
    try {
      const { actor, repo } = await context();
      const rows = await readGuidedMigrationRows(data.source);
      return await repo.apply(
        actor,
        rows,
        data.selected,
        data.token,
        await sourceFingerprint(data.source),
      );
    } catch {
      return null;
    }
  });
