'use strict';

// MLX uses tqdm; the CPU sampler prints a bar followed by a step count and iteration speed.
function parseImageStep(line) {
  const match = /^\s*\d+%\|[^|]*\|\s*(\d+)\/(\d+) \[/.exec(line)
    || /^\s*\|[=> ]+\|\s*(\d+)\/(\d+) -\s*(?:first step|[\d.]+(?:it\/s|s\/it))/.exec(line);
  if (!match) return null;
  const done = Number(match[1]), total = Number(match[2]);
  return Number.isSafeInteger(total) && total > 0 && done <= total ? { done, total } : null;
}

function imageLogLines(onLine) {
  let tail = '';
  return chunk => {
    const lines = (tail + chunk).split(/[\r\n]+/);
    tail = lines.pop().slice(-8192);
    for (const line of lines) if (line) onLine(line);
    // A terminal redraw starts with CR. Deliver the completed counter now, rather than waiting a whole step for the next CR.
    if ((tail.trimEnd().endsWith(']') || tail.endsWith('\x1b[K')) && parseImageStep(tail)) {
      onLine(tail);
      tail = '';
    }
  };
}

module.exports = { parseImageStep, imageLogLines };
