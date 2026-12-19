import { useInfiniteQuery } from "@tanstack/react-query";

import { listCompanyWorkPage } from "../company-work-server-fns";

export function useCompanyWorkQuery(companyId: string, actorScope?: unknown, enabled = true) {
  return useInfiniteQuery({
    queryKey: ["clients", companyId, "company-work", { actorScope }],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      listCompanyWorkPage({ data: { companyId, cursor: pageParam, limit: 100 } }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled,
    retry: false,
  });
}

export type CompanyWorkQuery = ReturnType<typeof useCompanyWorkQuery>;
