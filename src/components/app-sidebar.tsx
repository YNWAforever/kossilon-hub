import { useContext } from "react";
import { useRouterState } from "@tanstack/react-router";

import { AccountBlock, BrandBlock, NavList } from "./nav-content";
import { QuickSearchLauncherContext } from "@/features/quick-search/quick-search-launcher";
import { QuickSearchTrigger } from "@/features/quick-search/quick-search-trigger";

export function AppSidebar() {
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const openQuickSearch = useContext(QuickSearchLauncherContext);

  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex">
      <div className="flex h-14 items-center gap-2 border-b border-sidebar-border px-5">
        <BrandBlock />
      </div>
      {openQuickSearch ? (
        <div className="border-b border-sidebar-border p-2">
          <QuickSearchTrigger variant="sidebar" onClick={openQuickSearch} />
        </div>
      ) : null}

      <nav aria-label="主要導覽" className="flex-1 overflow-y-auto p-2">
        <NavList pathname={pathname} />
      </nav>

      <AccountBlock />
    </aside>
  );
}
