import { forwardRef, type AnchorHTMLAttributes, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";

import type { ActionLinkTarget } from "./action-model";

type ActionLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "target"> & {
  target: ActionLinkTarget;
  children: ReactNode;
};

export const ActionLink = forwardRef<HTMLAnchorElement, ActionLinkProps>(function ActionLink(
  { target, children, ...props },
  ref,
) {
  switch (target.kind) {
    case "annual-return":
      return (
        <Link
          ref={ref}
          to="/annual-returns/$id"
          params={{ id: target.id }}
          search={target.returnTo ? { returnTo: target.returnTo } : {}}
          {...props}
        >
          {children}
        </Link>
      );
    case "incorporation":
      return (
        <Link
          ref={ref}
          to="/incorporation/$id"
          params={{ id: target.id }}
          search={target.returnTo ? { returnTo: target.returnTo } : {}}
          {...props}
        >
          {children}
        </Link>
      );
    case "corporate-change":
      return (
        <Link
          ref={ref}
          to="/corporate-changes/$id"
          params={{ id: target.id }}
          search={target.returnTo ? { returnTo: target.returnTo } : {}}
          {...props}
        >
          {children}
        </Link>
      );
    case "company":
      return (
        <Link
          ref={ref}
          to="/clients/$id"
          params={{ id: target.id }}
          search={target.returnTo ? { returnTo: target.returnTo } : {}}
          {...props}
        >
          {children}
        </Link>
      );
    case "documents":
      return (
        <Link
          ref={ref}
          to="/documents"
          search={{
            ...(target.companyId ? { companyId: target.companyId } : {}),
            ...(target.caseId ? { caseId: target.caseId } : {}),
          }}
          {...props}
        >
          {children}
        </Link>
      );
    case "page":
      return (
        <Link ref={ref} to={target.to} {...props}>
          {children}
        </Link>
      );
  }
});
