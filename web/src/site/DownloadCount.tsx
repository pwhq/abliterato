import { useEffect, useState } from "react";
import { historicalDownloads } from "../shared/archives";

const avatars = ["elena_ruiz", "dev_patel", "mei_tanaka"];
const numberFormat = new Intl.NumberFormat("en-US");

export function DownloadCount(): React.JSX.Element {
  // Unknown until the site answers; the pre-rendered page shows an ellipsis in its place.
  const [count, setCount] = useState<number>();

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) {
        return;
      }
      try {
        const response = await fetch("/download-count.json", { cache: "no-cache", signal: controller.signal });
        if (response.ok) {
          const { total } = await response.json();
          if (Number.isSafeInteger(total) && total >= 0) {
            setCount((previous) => Math.max(previous ?? 0, total));
            return;
          }
        }
      } catch {
        // Fall through to the last recorded total when the site is offline.
      }
      if (!controller.signal.aborted) {
        setCount((previous) => previous ?? historicalDownloads);
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  return (
    <div className="mt-3 flex items-center gap-1.5 text-caption">
      <span className="flex shrink-0 -space-x-1.5" aria-hidden="true">
        {avatars.map((avatar) => (
          <img
            key={avatar}
            src={`/avatars/${avatar}.webp`}
            alt=""
            width={24}
            height={24}
            className="size-6 rounded-full border-2 border-surface bg-surface-raised object-cover"
          />
        ))}
      </span>
      <span className="leading-snug">
        Downloaded by <strong>Elena</strong>, <strong>Dev</strong>, <strong>Mei</strong>, and{" "}
        <strong className="tabular-nums">
          {count === undefined ? "…" : numberFormat.format(Math.max(0, count - avatars.length))}
        </strong>{" "}
        others
      </span>
    </div>
  );
}
