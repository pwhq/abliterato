import { useId } from "react";

// Each window in the 216 × 168 brand tile contains one complete pose, with room for its steps.
const poses = [
  { dance: "two-step", x: 4, y: 12, width: 54, height: 64 },
  { dance: "shuffle", x: 115, y: 6, width: 54, height: 64 },
  { dance: "hop", x: 51, y: 92, width: 54, height: 64 },
  { dance: "twist", x: 159, y: 94, width: 54, height: 64 },
];

export function MascotWallpaper({ scale = 1 }: { scale?: number }): React.JSX.Element {
  const id = useId();
  return (
    <svg className="mascot-wallpaper" aria-hidden="true" focusable="false" width="100%" height="100%">
      <defs>
        <image id={`${id}-poses`} href="/mascot-pattern.png" width="216" height="168" />
        <pattern
          id={`${id}-dance`}
          patternUnits="userSpaceOnUse"
          width="216"
          height="168"
          patternTransform={`scale(${scale})`}
        >
          {poses.map(({ dance, x, y, width, height }) => (
            <g key={dance} transform={`translate(${x} ${y})`}>
              <g className={`dancer dance-${dance}`}>
                <svg width={width} height={height} viewBox={`${x} ${y} ${width} ${height}`}>
                  <use href={`#${id}-poses`} />
                </svg>
              </g>
            </g>
          ))}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id}-dance)`} />
    </svg>
  );
}
