import { cn } from "../utils/cn";

/** The mascot next to the name. The mark is the ghost alone; only app icons put it on the gradient tile. */
export function Wordmark({
  className,
  iconClassName,
}: {
  className?: string;
  iconClassName?: string;
}): React.JSX.Element {
  return (
    <span className={cn("inline-flex items-center gap-2 align-middle", className)}>
      <img
        src="/mark.svg"
        alt=""
        width={160}
        height={244}
        className={cn("h-9 w-auto", iconClassName)}
        decoding="async"
      />
      <span className="translate-y-[0.1em] font-wordmark text-subtitle leading-none tracking-[-0.01em] text-ink">
        Abliterato
      </span>
    </span>
  );
}
