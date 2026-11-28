/**
 * Esc for stacked overlays: only the topmost open overlay hears it. The napkin card, the field guide opened from it,
 * the hints and the solution can be open together, and one press should close one of them, the one on top.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

const stack: { current: () => void }[] = [];

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || stack.length === 0) return;
  event.preventDefault();
  stack[stack.length - 1]!.current();
}

/** Calls `onEscape` when Esc is pressed while this is the topmost overlay that asked. Off while `active` is false. */
export function useEscape(onEscape: () => void, active = true): void {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const entry = { get current() { return handler.current; } };
    if (stack.length === 0) window.addEventListener('keydown', onKeyDown);
    stack.push(entry);
    return () => {
      stack.splice(stack.indexOf(entry), 1);
      if (stack.length === 0) window.removeEventListener('keydown', onKeyDown);
    };
  }, [active]);
}

/**
 * Focus for an overlay: when it opens, remember what had the focus; when it closes, give it back, so a keyboard
 * player lands where they were.
 */
export function useRestoreFocus(): void {
  // Read while rendering, before this overlay's own effects move the focus into it.
  const [previous] = useState(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(
    () => () => {
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    },
    [previous],
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps Tab and Shift+Tab inside `container` while it's mounted: from the last focusable element Tab wraps to the
 * first, and back. Focus that lands outside (a click on the page behind) is brought back in.
 */
export function useFocusTrap(container: { readonly current: HTMLElement | null }): void {
  useEffect(() => {
    const focusables = () => [...(container.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const onKeyDown = (event: KeyboardEvent) => {
      const root = container.current;
      if (event.key !== 'Tab' || !root) return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      // Off the list (the dialog's heading, or outside): Tab goes to the first, Shift+Tab to the last.
      const off = !items.includes(active as HTMLElement);
      if (event.shiftKey && (active === first || off)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || off)) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      const root = container.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) focusables()[0]?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [container]);
}

/** The handlers an overlay's backdrop spreads onto itself: `<div className="…-overlay" {...backdrop}>`. */
export interface BackdropHandlers {
  onPointerDown(event: { target: unknown; currentTarget: unknown }): void;
  onClick(event: { target: unknown; currentTarget: unknown }): void;
}

/**
 * A click on an overlay's backdrop closes it, like Esc. Only a click that both starts and ends on the backdrop itself
 * counts: one that starts inside the card (selecting text in an input, say) and is released outside it doesn't, though
 * the browser reports that click on the backdrop. Plain, so it can be tested without a DOM; `useBackdropClose` wraps
 * it for components.
 */
export function backdropClose(onClose: () => void): BackdropHandlers {
  let pressedOnBackdrop = false;
  return {
    onPointerDown: (event) => {
      pressedOnBackdrop = event.target === event.currentTarget;
    },
    onClick: (event) => {
      const close = pressedOnBackdrop && event.target === event.currentTarget;
      pressedOnBackdrop = false;
      if (close) onClose();
    },
  };
}

/** `backdropClose` for a component: spread the result onto the overlay element. */
export function useBackdropClose(onClose: () => void): BackdropHandlers {
  const handler = useRef(onClose);
  handler.current = onClose;
  return useMemo(() => backdropClose(() => handler.current()), []);
}
