// The Abliterato mark: a small ghost with a shackle-shaped loop, a raised hand and a keyhole belly button.
// One set of paths on a 256×256 box draws the static marks and the rig that the desktop app animates.
// The hand is its own shape and the loop is cut at SEAM, so both can move without redrawing the body.

export interface Glyph {
  /** Inner SVG markup at the glyph's own origin. */
  markup: string;
  width: number;
  height: number;
}

/** Optical sizes. Smaller marks keep the silhouette and carry heavier ink; the smallest drops the mouth and keyhole. */
export type Detail = "full" | "medium" | "small" | "tiny";

export const PAPER = "#FAF8F2";
export const INK = "#2E2767";
const SKY = "#8DB9E7";
const ROSE = "#E9A5BE";

interface Weight {
  outline: number;
  line: number;
  smile: number;
  eye: number;
  key: number;
}
const WEIGHT: Record<Detail, Weight> = {
  full: { outline: 2.55, line: 2.1, smile: 1.95, eye: 1, key: 1 },
  medium: { outline: 4.2, line: 3.3, smile: 3, eye: 1.35, key: 1.4 },
  small: { outline: 6.4, line: 4.8, smile: 4.2, eye: 1.75, key: 1.9 },
  tiny: { outline: 10.5, line: 0, smile: 0, eye: 2.5, key: 0 },
};

// Silhouette without the raised hand. The second subpath is the opening in the loop.
const BODY =
  "M97.4 70C93.7 54.5 97.7 37.2 109 25.8C120.1 14.8 136.7 12.2 150.1 18.3C166.6 25.5 173.2 42.8 170.1 59.8" +
  "Q168.9 69.1 164.8 75.8C178.5 85.7 187.4 97.8 188.1 112.4C189 129.6 186.8 140.9 191.3 154.8" +
  "C195.2 166.1 200.6 176.9 197.5 187.5C196.7 206.9 189.3 219.5 173.8 224.9Q168.1 227 162.2 227.8" +
  "C159.5 234.7 151.7 239.9 143.3 239.9C135.4 239.9 129.5 235.6 130.2 228.1L117.9 226.5" +
  "C112.7 233.6 104.4 235.5 98.6 232.8Q92.2 229.9 91.1 220.5C76.6 216.7 67 210 63.9 199" +
  "C62 191.2 62.3 177.4 63.7 167.6C65.4 155.6 68.8 143.4 69.6 131.4C71.5 104 78.2 81.1 97.4 70Z" +
  "M117.7 64.1C116.6 51 121.4 40.4 130.8 37.8C141.1 34.8 148.6 43.7 148.2 54.9Q148 61.4 145.1 67Q132.3 62.9 117.7 64.1Z";
// The back of the hand continues the silhouette; the palm line rests on the body.
const HAND_BACK = "M63.7 167.6C57.8 161.8 55.2 152.6 57.9 144.1Q60.2 134.6 69.6 131.4";
const HAND_PALM = "C77.7 128.3 85.5 130.7 87.7 137C90.8 145.5 82.4 151.2 76.5 155.3Q70.6 159.6 68.4 164.4";
const HAND = `${HAND_BACK}${HAND_PALM}Z`;
// Carries the hand's shadow a little past the wrist so no paper shows where the hand meets the body.
const WRIST = "M68.4 164.4L70.5 169.5 65.3 171.5V166.5Z";
const LINES = [
  "M161.7 173.3C166.1 184.5 176.8 193.9 186.1 193.5Q194.1 193.4 197.5 187.5",
  "M91.2 220.5Q109.5 226.3 130.2 228.1",
  "M151.6 228.4Q157.4 228.6 162.2 227.8",
].join("");
const SMILE = "M107.5 124.2Q113.5 132.1 121.6 126.9";
const SHADE = {
  side:
    "M143 13C164 21 170 49 156 76C168 86 179.3 95.8 180.4 112.7C181.6 129.8 179.2 144 184.9 160.2" +
    "C189.1 172.2 195.5 182.7 189.7 188.6C182.4 194.9 168.8 183.6 161.3 172.4C165.4 187.1 176.8 198.3 187.2 196.1" +
    "C181.9 213.1 168.3 221.4 153.2 224.7C152.8 233.3 142.6 239.3 133.4 233.5L126 245H206V10Z",
  loop: "M113.3 68C110.7 50.2 117.9 33.6 131.9 32.6C142.3 31.9 150.4 39.9 151.3 49.8C145.4 39.4 138.9 37.9 132.4 40C123 43.4 119.1 54.2 120.4 65Z",
  hand: "M57 148C60.9 155.1 65.1 158.9 70.4 155C77.9 149.4 86.2 145.4 87.8 136.5C91.8 145.8 85.3 154.2 77.9 158.8C69.2 164.3 66.4 168.4 64.5 177.2L55 168Z",
  hem: "M63.8 173.3C64.2 194.2 69.9 205.8 84.8 212C99.3 218.1 116.8 220.5 131.8 224.6L130.2 228.3 117.5 227.3C112.5 232.8 104.6 233.7 99.5 231.2L90.4 238.6 53 221.2Z",
};
const EYES: [number, number][] = [
  [97, 111.8],
  [136.7, 119.3],
];
const KEYHOLE = "M-1.1 .1a2.55 2.55 0 1 1 2.2 0l.8 3.8h-3.8Z";

// The face leans with the body, so eyes close and the mouth opens along this angle.
const TILT = 10.8;
// The loop and the crown of the head flex above this line.
const SEAM = 79;
const PIVOT = {
  figure: "124 238",
  crown: `131 ${SEAM}`,
  hand: "66 166",
  mouth: "114.5 126.6",
  key: "112.5 188.5",
};
// Ink bounds of the full-weight figure, measured from a render of the paths above.
const BOUNDS = { x: 55.3, y: 13.6, width: 144.4, height: 227.8 };
/** Room for the figure to hop, lean and wave inside its own box. */
export const RIG_BOX = { x: 44, y: 4, width: 168, height: 244 };

const STROKE = `fill="none" stroke="${INK}" stroke-linecap="round" stroke-linejoin="round"`;
const back = (pivot: string): string => `translate(${pivot.replace(/[\d.]+/g, "-$&")})`;

function clips(id: string): string {
  return (
    `<clipPath id="${id}-body"><path d="${BODY}" clip-rule="evenodd"/></clipPath>` +
    `<clipPath id="${id}-hand"><path d="${HAND}"/><path d="${WRIST}"/></clipPath>`
  );
}

/** Everything that never moves on its own: the body, its shadows and its outline. */
function base(detail: Detail, id: string): string {
  const w = WEIGHT[detail];
  return (
    `<path d="${BODY}" fill="${PAPER}" fill-rule="evenodd"/>` +
    `<g clip-path="url(#${id}-body)"><g fill="${SKY}"><path d="${SHADE.side}"/><path d="${SHADE.loop}"/></g>` +
    `<g fill="${ROSE}"><path d="${SHADE.hand}"/><path d="${SHADE.hem}"/></g></g>` +
    `<g ${STROKE}><path d="${BODY}" stroke-width="${w.outline}"/>` +
    (w.line ? `<path d="${LINES}" stroke-width="${w.line}"/>` : "") +
    `</g>`
  );
}

function hand(detail: Detail, id: string): string {
  const w = WEIGHT[detail];
  return (
    `<path d="${HAND}" fill="${PAPER}"/><path d="${SHADE.hand}" fill="${ROSE}" clip-path="url(#${id}-hand)"/>` +
    `<g ${STROKE}><path d="${HAND_BACK}" stroke-width="${w.outline}"/>` +
    `<path d="M69.6 131.4${HAND_PALM}" stroke-width="${w.line || w.outline}"/></g>`
  );
}

/** A static figure on the 256 box. `id` keeps its clip paths apart from other marks in the same document. */
function figure(detail: Detail, id: string): string {
  const w = WEIGHT[detail];
  const eyes = EYES.map(
    ([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="${(4.1 * w.eye).toFixed(2)}" ry="${(4.3 * w.eye).toFixed(2)}"/>`,
  ).join("");
  return (
    `<defs>${clips(id)}</defs>${base(detail, id)}${hand(detail, id)}` +
    (w.smile ? `<path d="${SMILE}" ${STROKE} stroke-width="${w.smile}"/>` : "") +
    `<g fill="${INK}">${eyes}` +
    (w.key ? `<path transform="translate(${PIVOT.key}) rotate(5) scale(${w.key})" d="${KEYHOLE}"/>` : "") +
    `</g>`
  );
}

/** The figure in a tight box with a little air, starting at (0, 0). */
export function mascotGlyph(detail: Detail = "full", id = "mascot"): Glyph {
  const pad = (WEIGHT[detail].outline - WEIGHT.full.outline) / 2 + 6;
  return {
    markup: `<g transform="translate(${(pad - BOUNDS.x).toFixed(2)} ${(pad - BOUNDS.y).toFixed(2)})">${figure(detail, id)}</g>`,
    width: BOUNDS.width + pad * 2,
    height: BOUNDS.height + pad * 2,
  };
}

/**
 * An animated group that turns or scales around `pivot`; motion lives in the app's stylesheet.
 * `inner` keeps its place on the 256 box. `local` is drawn around the pivot itself, turned by `turn`.
 */
function joint(name: string, pivot: string, inner: string, turn = 0, local = ""): string {
  const to = turn ? ` rotate(${turn})` : "";
  const from = turn ? `rotate(${-turn}) ` : "";
  return `<g transform="translate(${pivot})${to}"><g class="m-${name}"><g transform="${from}${back(pivot)}">${inner}</g>${local}</g></g>`;
}

function rig(detail: Detail): string {
  const w = WEIGHT[detail];
  const id = `m-${detail}`;
  // A smiling eye is an arch the width of the open one.
  const arch = [-5.6, 1.8, -6.6, 5.6, 1.8].map((n) => (n * (0.6 + 0.4 * w.eye)).toFixed(1));
  const eyes = EYES.map(([x, y]) => {
    const dot = `<ellipse class="m-dot" rx="${(4.1 * w.eye).toFixed(2)}" ry="${(4.3 * w.eye).toFixed(2)}" fill="${INK}"/>`;
    const arc = w.smile
      ? `<path class="m-arc" d="M${arch[0]} ${arch[1]}Q0 ${arch[2]} ${arch[3]} ${arch[4]}" ${STROKE} stroke-width="${(w.smile * 1.15).toFixed(2)}"/>`
      : "";
    return `<g transform="translate(${x} ${y}) rotate(${TILT})"><g class="m-eye">${dot}${arc}</g></g>`;
  }).join("");
  const mouth = w.smile
    ? joint(
        "mouth",
        PIVOT.mouth,
        `<path class="m-smile" d="${SMILE}" ${STROKE} stroke-width="${w.smile}"/>`,
        TILT,
        `<ellipse class="m-voice" rx="${(2.6 + 0.8 * w.smile).toFixed(2)}" ry="${(2.3 + 0.72 * w.smile).toFixed(2)}" fill="${INK}"/>`,
      )
    : "";
  const key = w.key
    ? `<g transform="translate(${PIVOT.key}) rotate(5)"><g class="m-key"><path d="${KEYHOLE}" fill="${INK}" transform="scale(${w.key})"/></g></g>`
    : "";
  const crown = `<g transform="translate(${PIVOT.crown})"><g class="m-crown"><use href="#${id}-base" transform="${back(PIVOT.crown)}" clip-path="url(#m-upper)"/></g></g>`;
  const parts =
    `${crown}<use href="#${id}-base" clip-path="url(#m-lower)"/>` +
    joint("hand", PIVOT.hand, hand(detail, "m")) +
    `<g class="m-face">${eyes}${mouth}</g>${key}`;
  const { x, y, width, height } = RIG_BOX;
  return (
    `<svg class="mascot-svg" viewBox="${x} ${y} ${width} ${height}" width="${width}" height="${height}" aria-hidden="true" focusable="false">` +
    joint("figure", PIVOT.figure, parts) +
    `</svg>`
  );
}

/** The cuts the desktop app animates: its largest figure stands about 100 px tall, so it never needs the finest one. */
export type RigDetail = Exclude<Detail, "full">;
const RIGS: RigDetail[] = ["medium", "small", "tiny"];

export interface MascotArt {
  /** Shared clip paths and body art; add once to the document before any figure. */
  defs: string;
  rig: Record<RigDetail, string>;
}

/** Markup for the desktop app: every figure reuses the shared body art and adds its own moving parts. */
export function mascotArt(): MascotArt {
  const shared = RIGS.map((detail) => `<g id="m-${detail}-base">${base(detail, "m")}</g>`).join("");
  // The crown overlaps the body below the seam, and the body is drawn over it, so the cut never shows.
  const cut =
    `<clipPath id="m-upper"><rect x="0" y="-80" width="256" height="${SEAM + 88}"/></clipPath>` +
    `<clipPath id="m-lower"><rect x="0" y="${SEAM}" width="256" height="${256 - SEAM + 40}"/></clipPath>`;
  return {
    defs: `<svg class="mascot-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>${clips("m")}${cut}${shared}</defs></svg>`,
    rig: { medium: rig("medium"), small: rig("small"), tiny: rig("tiny") },
  };
}
