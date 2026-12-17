// Splits extracted PDF pages into ~300-350 token (~1,350 char) overlapping chunks while preserving page boundaries.

export const DEFAULT_CHUNK_MAX_CHARS = 1350; // ~335 tokens (~300-350 tokens target)
export const DEFAULT_CHUNK_OVERLAP_CHARS = 200; // ~50 tokens overlap

/**
 * Finds a clean split index near maxChars inside text, preferring paragraph, sentence, then word boundaries.
 *
 * @param {string} text
 * @param {number} maxChars
 * @returns {number}
 */
function findCleanSplitEnd(text, maxChars) {
  if (text.length <= maxChars) {
    return text.length;
  }

  const slice = text.slice(0, maxChars);
  const minAccept = Math.floor(maxChars * 0.55);

  const paraBreak = slice.lastIndexOf("\n\n");
  if (paraBreak >= minAccept) {
    return paraBreak + 2;
  }

  const lineBreak = slice.lastIndexOf("\n");
  if (lineBreak >= minAccept) {
    return lineBreak + 1;
  }

  for (const sep of [". ", "! ", "? "]) {
    const idx = slice.lastIndexOf(sep);
    if (idx >= minAccept) {
      return idx + sep.length;
    }
  }

  const spaceIdx = slice.lastIndexOf(" ");
  if (spaceIdx >= minAccept) {
    return spaceIdx + 1;
  }

  return maxChars;
}

/**
 * Computes the next start offset so consecutive chunks overlap cleanly without breaking mid-word.
 *
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {number} overlapChars
 * @returns {number}
 */
function computeNextStart(text, start, end, overlapChars) {
  if (end >= text.length) {
    return text.length;
  }

  if (overlapChars <= 0) {
    return end;
  }

  let nextStart = Math.max(start + 1, end - overlapChars);

  // Snap forward to the next whitespace boundary if nextStart landed mid-word
  if (nextStart > start && nextStart < end && !/\s/.test(text[nextStart - 1])) {
    const nextSpace = text.indexOf(" ", nextStart);
    if (nextSpace !== -1 && nextSpace < end) {
      nextStart = nextSpace + 1;
    }
  }

  // Always guarantee forward progress
  if (nextStart <= start) {
    return end;
  }

  return nextStart;
}

/**
 * Splits a single page of text into overlapping chunks without crossing page boundaries.
 *
 * @param {string} pageText
 * @param {{ maxChars?: number, overlapChars?: number }} [options]
 * @returns {string[]}
 */
export function chunkSinglePageText(pageText, options = {}) {
  if (!pageText || typeof pageText !== "string") {
    return [];
  }

  const normalized = pageText.trim();
  if (!normalized) {
    return [];
  }

  const maxChars =
    Number.isFinite(options.maxChars) && options.maxChars > 0
      ? Math.floor(options.maxChars)
      : DEFAULT_CHUNK_MAX_CHARS;
  const overlapChars =
    Number.isFinite(options.overlapChars) && options.overlapChars >= 0
      ? Math.min(Math.floor(options.overlapChars), Math.floor(maxChars * 0.5))
      : DEFAULT_CHUNK_OVERLAP_CHARS;

  const chunks = [];
  let start = 0;

  while (start < normalized.length) {
    while (start < normalized.length && /\s/.test(normalized[start])) {
      start += 1;
    }
    if (start >= normalized.length) break;

    const remaining = normalized.slice(start);
    const localEnd = findCleanSplitEnd(remaining, maxChars);
    const end = start + localEnd;
    const content = normalized.slice(start, end).trim();

    if (content) {
      chunks.push(content);
    }

    if (end >= normalized.length) {
      break;
    }

    start = computeNextStart(normalized, start, end, overlapChars);
  }

  return chunks;
}

/**
 * Chunks extracted document pages into page-scoped chunks for vector indexing.
 * Every chunk stays strictly inside a single page and retains its pageNumber.
 *
 * @param {Array<{ pageNumber: number, text: string }>} pages
 * @param {{ maxChars?: number, overlapChars?: number }} [options]
 * @returns {Array<{ pageNumber: number, chunkIndex: number, content: string }>}
 */
export function chunkDocumentPages(pages, options = {}) {
  if (!Array.isArray(pages) || pages.length === 0) {
    return [];
  }

  const sortedPages = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const allChunks = [];
  let chunkIndex = 0;

  for (const page of sortedPages) {
    const pageNumber = Number(page?.pageNumber);
    if (!Number.isInteger(pageNumber) || pageNumber <= 0) {
      continue;
    }

    const pageChunks = chunkSinglePageText(page.text, options);
    for (const content of pageChunks) {
      allChunks.push({
        pageNumber,
        chunkIndex,
        content,
      });
      chunkIndex += 1;
    }
  }

  return allChunks;
}
