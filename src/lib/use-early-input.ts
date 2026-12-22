import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Keeps what someone entered in a server-rendered form before React took over.
 *
 * The fields are visible and usable as soon as the HTML arrives, but their React
 * state still starts empty. Without this the first re-render writes that empty
 * state back over the typed or autofilled text. A layout effect, because it must
 * run before any other effect can cause that re-render.
 */
export function useEarlyInput(
  form: RefObject<HTMLFormElement | null>,
  adopt: (fields: {
    text: (id: string) => string | undefined;
    checked: (id: string) => boolean;
  }) => void,
) {
  const adoptOnce = useRef(adopt);
  useLayoutEffect(() => {
    const element = form.current;
    if (!element) return;
    const field = (id: string) => element.elements.namedItem(id);
    adoptOnce.current({
      text: (id) => {
        const node = field(id);
        return node && "value" in node && node.value ? node.value : undefined;
      },
      checked: (id) => {
        const node = field(id);
        return node instanceof HTMLInputElement && node.checked;
      },
    });
  }, [form]);
}
