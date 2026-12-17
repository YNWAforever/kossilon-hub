import { z } from "zod";

export const tenantActions = ["export", "retention-review", "hold", "offboard"] as const;
export type TenantAction = (typeof tenantActions)[number];
export const tenantCommand = z
  .strictObject({
    action: z.enum(tenantActions),
    confirm: z.enum(tenantActions),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine((value) => value.action === value.confirm);
export type TenantCommand = z.infer<typeof tenantCommand>;
export type TenantBlocker =
  | "hold"
  | "retention"
  | "inventory"
  | "recovery"
  | "delivery"
  | "export"
  | "requested";
export type TenantPreview = {
  firm: string;
  revision: string;
  held: boolean;
  retainUntil: string | null;
  companies: number;
  filings: number;
  documents: number;
  versions: number;
  unverified: number;
  memberships: number;
  staff: number;
  expiringMessages: number;
  exportAvailable: boolean;
  retentionRequested: boolean;
  blockers: TenantBlocker[];
  lastEvent: { action: TenantAction; at: string } | null;
};
export type TenantResult =
  | { action: "export"; content: string; sha256: string }
  | { action: Exclude<TenantAction, "export"> };

export function permittedAction(view: TenantPreview, action: TenantAction) {
  switch (action) {
    case "hold":
      return !view.held;
    case "retention-review":
      return !view.retentionRequested;
    case "export":
      return view.exportAvailable;
    case "offboard":
      return view.blockers.length === 0;
  }
}
