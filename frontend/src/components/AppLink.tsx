import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";
import { navigateTo } from "../lib/router";

interface AppLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  to: string;
  replace?: boolean;
  /** Optional custom handler for unmodified left clicks instead of default pushState navigation. */
  onNavigate?: () => void;
  children: ReactNode;
}

/**
 * Native <a> wrapper that supports Ctrl/Cmd+Click, middle-click, and mobile long-press
 * "Open in new tab" while keeping normal left clicks as instant SPA navigation.
 */
export function AppLink({
  to,
  replace = false,
  onNavigate,
  onClick,
  target,
  children,
  ...rest
}: AppLinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      target === "_blank" ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    if (onNavigate) {
      onNavigate();
    } else {
      navigateTo(to, { replace });
    }
  };

  return (
    <a href={to} target={target} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}

export function NewTabIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14 5h5v5" />
      <path d="M10 14 19 5" />
      <path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4" />
    </svg>
  );
}
