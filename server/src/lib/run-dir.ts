import { mkdirSync } from "node:fs";
import path from "node:path";

/** outputs/YYYYmmdd-HHMMSS, or -2, -3... if that name is taken; mkdir is atomic so concurrent writers never collide. */
export function newRunDir(outputs: string, now: Date = new Date()): string {
  mkdirSync(outputs, { recursive: true });
  const z = (n: number): string => String(n).padStart(2, "0");
  const ts = `${now.getFullYear()}${z(now.getMonth() + 1)}${z(now.getDate())}-${z(now.getHours())}${z(now.getMinutes())}${z(now.getSeconds())}`;
  for (let k = 1; k < 1000; k++) {
    const dir = path.join(outputs, k === 1 ? ts : `${ts}-${k}`);
    try {
      mkdirSync(dir);
      return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }
  }
  throw new Error("could not create a run folder");
}
