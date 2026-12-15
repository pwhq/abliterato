import { useEffect, useRef } from "react";

const RADIUS = 100;
const POINTER_MOTION = "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)";

type Paint = (x: number, y: number, lift: number) => void;

/** Only the cells touched by the lens need a bitmap. The rest of the grid is CSS. */
function prepareLens(canvas: HTMLCanvasElement, panel: HTMLElement): Paint | undefined {
  const surface = getComputedStyle(panel);
  const cell = parseFloat(surface.getPropertyValue("--grid-cell"));
  if (!(cell > 0) || !Number.isFinite(cell)) {
    return;
  }
  const pen = canvas.getContext("2d");
  if (!pen) {
    return;
  }
  // The extra cell lets the tile snap to the underlying lattice as its center moves smoothly.
  const side = (Math.ceil((2 * RADIUS) / cell) + 1) * cell;
  const pixels = Math.ceil(side * Math.min(window.devicePixelRatio || 1, 2));
  canvas.style.width = canvas.style.height = `${side}px`;
  canvas.width = canvas.height = pixels;
  pen.setTransform(pixels / side, 0, 0, pixels / side, 0, 0);
  const fill = surface.backgroundColor;
  const line = surface.getPropertyValue("--grid-line");
  const highlight = getComputedStyle(canvas).color;

  return (x, y, lift) => {
    const left = Math.floor((x - RADIUS) / cell) * cell;
    const top = Math.floor((y - RADIUS) / cell) * cell;
    canvas.style.transform = `translate(${left}px, ${top}px)`;
    const cx = x - left;
    const cy = y - top;
    pen.fillStyle = fill;
    pen.fillRect(0, 0, side, side);
    pen.beginPath();
    const vertex = (col: number, row: number, first: boolean): void => {
      const dx = col + 0.5 - cx;
      const dy = row + 0.5 - cy;
      const falloff = Math.max(0, 1 - (dx * dx + dy * dy) / (RADIUS * RADIUS));
      const rise = lift * falloff * falloff;
      const projection = 1 / (1 - 0.11 * rise);
      const px = cx + dx * projection;
      const py = cy + dy * projection - 3 * rise;
      if (first) {
        pen.moveTo(px, py);
      } else {
        pen.lineTo(px, py);
      }
    };
    for (let row = 0; row <= side; row += cell) {
      for (let col = 0; col <= side; col += cell) {
        vertex(col, row, col === 0);
      }
    }
    for (let col = 0; col <= side; col += cell) {
      for (let row = 0; row <= side; row += cell) {
        vertex(col, row, row === 0);
      }
    }
    pen.strokeStyle = line;
    pen.stroke();
    const shading = pen.createRadialGradient(cx - 12, cy - 16, 0, cx, cy, RADIUS);
    shading.addColorStop(0, highlight);
    shading.addColorStop(1, "transparent");
    pen.strokeStyle = shading;
    pen.globalAlpha = lift;
    pen.stroke();
    pen.globalAlpha = 1;
  };
}

export function HoverGrid(): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const panel = canvas?.closest<HTMLElement>(".hover-grid");
    if (!canvas || !panel) {
      return;
    }
    const motion = matchMedia(POINTER_MOTION);
    let paint: Paint | undefined;
    let activeEvents: AbortController | undefined;
    let frame = 0,
      previous = 0;
    let x = 0,
      y = 0,
      targetX = 0,
      targetY = 0,
      lift = 0,
      targetLift = 0;
    let clientX = 0,
      clientY = 0;
    let positionChanged = false;

    const reset = (): void => {
      activeEvents?.abort();
      activeEvents = undefined;
      cancelAnimationFrame(frame);
      frame = previous = lift = targetLift = 0;
      positionChanged = false;
      paint = undefined;
      canvas.hidden = true;
      if (canvas.width) {
        canvas.width = canvas.height = 0;
      }
    };
    const draw = (time: number): void => {
      frame = 0;
      if (!paint) {
        return;
      }
      if (positionChanged) {
        const box = panel.getBoundingClientRect();
        if (clientX < box.left || clientX >= box.right || clientY < box.top || clientY >= box.bottom) {
          reset();
          return;
        }
        targetX = clientX - box.left;
        targetY = clientY - box.top;
        positionChanged = false;
        if (canvas.hidden) {
          x = targetX;
          y = targetY;
          canvas.hidden = false;
        }
      }
      const dt = previous ? Math.min(50, time - previous) : 16;
      previous = time;
      const follow = 1 - Math.exp(-dt / 48);
      x += (targetX - x) * follow;
      y += (targetY - y) * follow;
      lift += (targetLift - lift) * (1 - Math.exp(-dt / 70));
      if (!targetLift && lift < 0.005) {
        reset();
        return;
      }
      paint(x, y, lift);
      if (Math.abs(x - targetX) + Math.abs(y - targetY) > 0.1 || Math.abs(lift - targetLift) > 0.005) {
        schedule();
      } else {
        previous = 0;
      }
    };
    function schedule(): void {
      if (!frame) {
        frame = requestAnimationFrame(draw);
      }
    }
    const reposition = (): void => {
      positionChanged = true;
      schedule();
    };
    const leave = (): void => {
      if (canvas.hidden) {
        reset();
      } else {
        targetLift = 0;
        schedule();
      }
    };
    const move = (event: PointerEvent): void => {
      if (
        !motion.matches ||
        event.pointerType === "touch" ||
        document.hidden ||
        (event.target instanceof Element && event.target.closest("[data-grid-opaque]"))
      ) {
        if (paint) {
          reset();
        }
        return;
      }
      if (!paint) {
        paint = prepareLens(canvas, panel);
        if (!paint) {
          return;
        }
        activeEvents = new AbortController();
        const options = { signal: activeEvents.signal, passive: true };
        panel.addEventListener("pointerleave", leave, options);
        panel.addEventListener("pointercancel", reset, options);
        motion.addEventListener("change", reset, options);
        document.addEventListener("visibilitychange", reset, options);
        window.addEventListener("pagehide", reset, options);
        window.addEventListener("blur", reset, options);
        window.addEventListener("resize", reset, options);
        window.addEventListener("scroll", reposition, { ...options, capture: true });
      }
      clientX = event.clientX;
      clientY = event.clientY;
      targetLift = 1;
      reposition();
    };
    panel.addEventListener("pointermove", move, { passive: true });
    return () => {
      panel.removeEventListener("pointermove", move);
      reset();
    };
  }, []);
  return (
    <div className="hover-grid-layer" aria-hidden="true">
      <canvas ref={ref} width={0} height={0} hidden />
    </div>
  );
}
