// @ts-check
'use strict';
const { createHash } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');

/** Identify the running daemon using the byte format in lib/abimg_cli.py. @param {string} lib */
function codeVersion(lib) {
  try {
    const hash = createHash('sha1');
    for (const name of readdirSync(lib).filter(file => file.endsWith('.py')).sort()) {
      hash.update(name).update('\0').update(readFileSync(path.join(lib, name)));
    }
    return hash.digest('hex').slice(0, 12);
  } catch {
    return null;
  }
}

module.exports = { codeVersion };
