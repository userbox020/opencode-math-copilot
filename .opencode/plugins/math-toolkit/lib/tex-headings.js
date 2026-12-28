function decodeEntities(value) {
  return value
    .replace(/&emsp;/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, number) => String.fromCodePoint(parseInt(number, 10)));
}

/** Strip real HTML tags only; preserve comparison operators such as `1 <= q < 4`. */
function stripHtml(value) {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[a-zA-Z/!][^>]*>/g, "");
}

export function cleanMarkup(value) {
  return decodeEntities(stripHtml(value))
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function bracedValue(line, openIndex) {
  let depth = 0;
  let value = "";
  for (let i = openIndex; i < line.length; i++) {
    const char = line[i];
    if (char === "{") {
      depth++;
      if (depth === 1) continue;
    } else if (char === "}") {
      depth--;
      if (depth === 0) return value;
    }
    if (depth > 0) value += char;
  }
  return value;
}

// Keep the indexer's single-line syntax. Even an untitled heading can end a quote's scope.
export function parseTexHeading(line) {
  const match = line.match(/^\s*\\(section|subsection|subsubsection)\*?\s*\{/);
  if (!match) return null;
  const title = cleanMarkup(bracedValue(line, match[0].length - 1))
    .replace(/\\texorpdfstring\{([^{}]*)\}\{([^{}]*)\}/g, "$1")
    .replace(/\\(?:emph|textbf|textit|texttt|mathrm|mathbf|mathit)\{([^{}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z]+\*?/g, "")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return { title, level: match[1] };
}
