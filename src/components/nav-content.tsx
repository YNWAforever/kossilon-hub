import { roleLabel } from "@/features/auth/role-labels";
import { Link } from "@tanstack/react-router";
import { ChevronDown, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";

import { cn } from "@/lib/utils";
import { PRODUCT_NAME, PRODUCT_TAGLINE_ZH } from "@/lib/brand";
import { useAuth } from "@/features/auth/auth-context-neon";
import {
  hiddenNavPaths,
  useRuntimeCapabilities,
} from "@/features/operations/use-runtime-capabilities";
import { isNavItemActive, navGroupsForRole } from "./navigation";

/**
 * Grouped destination list shared by the desktop sidebar and the mobile drawer.
 * `onNavigate` lets the drawer close itself after a selection.
 *
 * Unprovisioned integrations are hidden in production (never in the fixture
 * demo), so navigation cannot imply a capability the deployment does not have.
 */
export function NavList({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  const { session } = useAuth();
  const { dataMode, configured } = useRuntimeCapabilities();
  const hiddenTo = hiddenNavPaths({ dataMode, configured });
  const groups = navGroupsForRole(session?.role, { hiddenTo });

  const renderItems = (items: ReturnType<typeof navGroupsForRole>[number]["items"]) => (
    <ul className="space-y-0.5">
      {items.map((item) => {
        const active = isNavItemActive(item, pathname);
        const Icon = item.icon;
        return (
          <li key={item.to}>
            <Link
              to={item.to as never}
              activeOptions={item.exact ? { exact: true } : undefined}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "group flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition",
                item.nested && "ml-3",
                active
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
              )}
            >
              <Icon
                className={cn(
                  "h-4 w-4 shrink-0",
                  active ? "text-primary" : "text-muted-foreground group-hover:text-foreground",
                )}
              />
              <span>{item.label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="space-y-5">
      {groups.map((group) => {
        const activeInGroup = group.items.some((item) => isNavItemActive(item, pathname));
        if (group.collapsible) {
          return (
            <details
              key={`${group.heading}:${pathname}`}
              open={activeInGroup ? true : undefined}
              className="group"
            >
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-3 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:bg-sidebar-accent/40">
                <span>{group.heading}</span>
                <ChevronDown
                  aria-hidden="true"
                  className="ml-auto size-3.5 transition-transform group-open:rotate-180"
                />
              </summary>
              <div className="pt-1">{renderItems(group.items)}</div>
            </details>
          );
        }
        return (
          <div key={group.heading}>
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {group.heading}
            </div>
            {renderItems(group.items)}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Signed-in identity plus sign-out. Lives in the sidebar and drawer, which every
 * authenticated screen renders, rather than in a per-page header — that is what
 * previously left users with no way to sign out on most routes.
 */
export function AccountBlock() {
  const { session, signOut } = useAuth();

  return (
    <div className="flex items-center gap-2 border-t border-sidebar-border p-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sand text-xs font-semibold text-white">
        {session?.initials ?? "--"}
      </div>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="truncate text-xs font-semibold text-foreground">
          {session?.name ?? "已登入"}
        </div>
        <div className="truncate text-[10px] text-muted-foreground">{roleLabel(session?.role)}</div>
      </div>
      <Button
        variant="ghost"
        size="icon"
        onClick={signOut}
        aria-label="登出"
        title="登出"
        className="h-11 w-11 text-muted-foreground hover:text-foreground"
      >
        <LogOut className="h-4 w-4" />
      </Button>
    </div>
  );
}

export function BrandBlock() {
  return (
    <div className="flex items-center gap-2">
      <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
        <span className="font-display text-sm font-bold">C</span>
      </div>
      <div className="leading-tight">
        <div className="font-display text-sm font-semibold text-sidebar-foreground">
          {PRODUCT_NAME}
        </div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {PRODUCT_TAGLINE_ZH}
        </div>
      </div>
    </div>
  );
}
