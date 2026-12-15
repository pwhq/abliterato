import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const checkout = fileURLToPath(new URL("../../../app/assets/", import.meta.url));
/** Assets next to the compiled server, or the same files in the development checkout. */
export const uiAssets = existsSync(path.join(checkout, "design-tokens.css")) ? checkout : path.join(path.dirname(process.execPath), "ui-assets");
