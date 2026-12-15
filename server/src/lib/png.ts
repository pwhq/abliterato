import { closeSync, openSync, readSync } from "node:fs";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from the IHDR chunk without decoding, or null when the header is not there yet. */
export function pngSize(file: string): [number, number] | null {
  try {
    const fd = openSync(file, "r");
    const head = Buffer.alloc(24);
    const read = readSync(fd, head, 0, 24, 0);
    closeSync(fd);
    if (read === 24 && head.toString("ascii", 12, 16) === "IHDR") {
      return [head.readUInt32BE(16), head.readUInt32BE(20)];
    }
  } catch {}
  return null;
}

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).equals(PNG_MAGIC);
}

/** Sniff the formats the engine reads (PNG, JPEG, WEBP, HEIC/HEIF, BMP, TIFF). */
export function sniffImage(bytes: Uint8Array): string | null {
  if (isPng(bytes)) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  const ascii = Buffer.from(bytes.subarray(0, 16)).toString("latin1");
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") {
    return "image/webp";
  }
  if (ascii.slice(4, 8) === "ftyp") {
    return "image/heic";
  }
  if (ascii.startsWith("BM")) {
    return "image/bmp";
  }
  if (ascii.startsWith("II*\0") || ascii.startsWith("MM\0*")) {
    return "image/tiff";
  }
  return null;
}
