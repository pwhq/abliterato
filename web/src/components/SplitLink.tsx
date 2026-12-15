import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { cn } from "../utils/cn";

function ripple(event: PointerEvent<HTMLElement> | MouseEvent<HTMLElement>): void {
  const keyboard = event.type === "click";
  if (
    event.button !== 0 ||
    (keyboard && event.detail !== 0) ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return;
  }
  const control = event.currentTarget;
  const box = control.getBoundingClientRect();
  const x = keyboard ? box.width / 2 : event.clientX - box.left;
  const y = keyboard ? box.height / 2 : event.clientY - box.top;
  const radius = Math.hypot(Math.max(x, box.width - x), Math.max(y, box.height - y));
  const origin = `translate(${x - 0.5}px, ${y - 0.5}px)`;
  const ink = control.querySelector<HTMLElement>(".press-ripple")!;
  for (const active of ink.getAnimations()) {
    active.cancel();
  }
  ink.animate(
    [
      { transform: `${origin} scale(4)`, opacity: 0.48 },
      { transform: `${origin} scale(${2 * radius})`, opacity: 0 },
    ],
    { duration: 460, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  );
}

export function SplitLink({
  href,
  label,
  toggleLabel,
  popoverId,
  className,
  children,
}: {
  href: string;
  label: ReactNode;
  toggleLabel: string;
  popoverId: string;
  className?: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className={cn("split-control", className)}>
      <a className="control control-primary" href={href} onPointerDown={ripple} onClick={ripple}>
        <span>{label}</span>
        <span className="press-ripple" aria-hidden="true" />
      </a>
      <button
        type="button"
        className="control control-primary split-toggle"
        aria-label={toggleLabel}
        popoverTarget={popoverId}
        onPointerDown={ripple}
        onClick={ripple}
      >
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
          <path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span className="press-ripple" aria-hidden="true" />
      </button>
      {children}
    </div>
  );
}
