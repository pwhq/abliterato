import { useState } from "react";

export function useSlideshow(count: number) {
  const [index, setIndex] = useState(0);
  function step(offset: number) {
    setIndex((current) => (current + offset + count) % count);
  }
  return { index, count, step };
}

const directions = [
  { name: "Previous", offset: -1, path: "m10 3-5 5 5 5" },
  { name: "Next", offset: 1, path: "m6 3 5 5-5 5" },
] as const;

export function SlideshowBar({
  title,
  item,
  index,
  count,
  step,
}: ReturnType<typeof useSlideshow> & {
  title: string;
  item: "Feature" | "Use case";
}): React.JSX.Element {
  return (
    <div className="panel-bar slideshow-bar">
      <span>{title}</span>
      <div
        className="slide-navigation"
        role="group"
        aria-label={`${item} navigation`}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            step(event.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <span className="slide-count" aria-hidden="true">
          {index + 1} / {count}
        </span>
        {directions.map(({ name, offset, path }) => (
          <button key={name} type="button" aria-label={`${name} ${item.toLowerCase()}`} onClick={() => step(offset)}>
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d={path} />
            </svg>
          </button>
        ))}
      </div>
    </div>
  );
}
