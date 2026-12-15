import { archiveFilename, type Platform } from "../../web/src/shared/archives";
import pkg from "../package.json";

const [target, version = pkg.version] = process.argv.slice(2);
console.log(archiveFilename(target as Platform, version));
