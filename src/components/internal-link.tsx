import { forwardRef, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { useNavigate } from "@tanstack/react-router";

/**
 * A link to another screen of the app, given as a full href (path, query and
 * hash), that navigates through the router instead of reloading the page.
 *
 * Back links and blocker actions arrive as ready-made hrefs such as
 * `/clients/…?returnTo=%2Ftoday`, which `<Link to>` does not take apart, so
 * they were plain `<a href>`s and every click reloaded the whole app and
 * dropped its cache. This keeps the anchor (open in new tab, copy link and
 * middle-click still work) and only intercepts a plain left click on an
 * internal path. In-page `#anchors` and anything external stay ordinary links.
 */
export const InternalLink = forwardRef<
  HTMLAnchorElement,
  AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }
>(function InternalLink({ href, onClick, target, ...props }, ref) {
  const navigate = useNavigate();
  const routable = href.startsWith("/") && !href.startsWith("//");

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (
      !routable ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (target && target !== "_self")
    )
      return;
    event.preventDefault();
    void navigate({ href });
  }

  return <a ref={ref} href={href} target={target} onClick={handleClick} {...props} />;
});
