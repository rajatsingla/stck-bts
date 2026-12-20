/**
 * Reads a pdf.js document into plain data the chapter UI works on (the EPUB
 * reader gives the same shape):
 *
 *   { kind: 'pdf', title, fingerprint, pageCount, blocks, outline, sections }
 *
 * `blocks` is the whole text, in reading order, as paragraphs ('p'), headings
 * ('h') and list items ('li'), each with styled `runs` (bold / italic, read from
 * the font names) and their plain `text`. Each block has a `key` that orders it
 * in the document: page index * PAGE_SPAN + its distance from the page top.
 * Outline nodes and sections carry a key too, so a chapter is the run of blocks
 * between two keys.
 *
 * Not detected: images, tables, footnotes, block quotes.
 */
import { dropLeading, normalizeRuns, runsText, withoutMarks, withoutNoteMarkers } from '../runs.js';

export const PAGE_SPAN = 100000;
const SECTION_PAGES = 10; // the last-resort split, when there's no outline or headings

const LIGATURES = /[\uFB00-\uFB06]/g;
// control characters pdf.js sometimes passes through
const JUNK = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g;
// a word broken across lines ends in one of these: hyphen, Unicode hyphen, soft hyphen
const LINE_HYPHEN = /\p{L}[-\u2010\u00AD]$/u;
const PAGE_NUMBER = /^(page\s+)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i;
const SENTENCE_END = /[.!?:;"”’')\]…]$/;
// list markers at the start of a body line; dashes are left out, they open dialogue in many languages
const BULLET = /^[•◦▪▫●○■□➢►✓✔⁃]\s*/u;
const NUMBERED = /^\d{1,2}[.)]\s+(?=\S)/;

/** Bold / italic from a font's PostScript name: "ABCDEF+Garamond-BoldItalic", "Arial-ItalicMT", "Minion-BdIt". */
function fontStyle(name) {
  const bare = name.replace(/^[A-Z]{6}\+/, '');
  return {
    bold: /bold|black|heavy|semibold|demi|[-_,]bd(it)?$/i.test(bare),
    italic: /italic|oblique|[-_,](bd)?it$/i.test(bare),
  };
}

const clean = (text) => text.replace(LIGATURES, (c) => c.normalize('NFKC')).replace(JUNK, '');

/** `pdf` must be opened with `fontExtraProperties: true`, or font names (bold / italic) are unknown. */
export async function readPdf(pdf, onProgress) {
  const pages = [];
  const styles = new Map(); // pdf.js font id -> { bold, italic }; ids are unique per document
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    await page.getOperatorList(); // loads the page's fonts into commonObjs, with their names
    const styleOf = (fontName) => {
      if (!styles.has(fontName)) {
        let name = '';
        try {
          name = page.commonObjs.get(fontName)?.name || '';
        } catch {
          // font not loaded: plain
        }
        styles.set(fontName, fontStyle(name));
      }
      return styles.get(fontName);
    };
    pages.push({ index: number - 1, top: page.view[3], lines: toLines(content.items, styleOf) });
    page.cleanup();
    onProgress?.(number, pdf.numPages);
  }

  const bodySize = dominantSize(pages);
  stripRunningLines(pages, bodySize);
  const blocks = dropBookWideMarks(buildBlocks(pages, bodySize));
  assignHeadingLevels(blocks);

  const info = (await pdf.getMetadata().catch(() => null))?.info || {};
  const sections = [];
  for (let page = 0; page < pages.length; page += SECTION_PAGES) {
    sections.push({ key: page * PAGE_SPAN, title: `Part ${sections.length + 1}` });
  }
  return {
    kind: 'pdf',
    title: typeof info.Title === 'string' ? info.Title.trim() : '',
    fingerprint: pdf.fingerprints[0],
    pageCount: pdf.numPages,
    outline: await readOutline(pdf, pages, bodySize),
    sections,
    blocks,
  };
}

// ----- lines -----

/** pdf.js text items -> lines of { runs, text, x, xEnd, y, size } (PDF user space, y up). */
function toLines(items, styleOf) {
  const lines = [];
  let line = null;
  let endOfLine = true;
  for (const item of items) {
    if (typeof item.str !== 'string') continue; // marked-content markers
    const text = clean(item.str);
    if (!text.trim()) {
      if (item.hasEOL) endOfLine = true;
      continue;
    }
    const [a, b, c, d, x, y] = item.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b) || item.height || 1;
    const continues =
      line &&
      !endOfLine &&
      Math.abs(y - line.y) < Math.max(size, line.lastSize) * 0.5 &&
      x > line.xEnd - size;
    const style = styleOf(item.fontName);
    if (!continues) {
      line = { text: '', runs: [], x, y, xEnd: x, lastSize: size, sizes: new Map() };
      lines.push(line);
    } else if (x - line.xEnd > size * 0.15 && !/\s$/.test(line.text) && !/^\s/.test(text)) {
      line.text += ' ';
      line.runs.push({ text: ' ' });
    }
    line.text += text;
    line.runs.push({ text, ...style });
    line.xEnd = Math.max(line.xEnd, x + item.width);
    line.lastSize = size;
    const rounded = Math.round(size * 2) / 2;
    line.sizes.set(rounded, (line.sizes.get(rounded) || 0) + text.length);
    endOfLine = item.hasEOL;
  }

  return lines
    .map((l) => {
      const runs = normalizeRuns(l.runs);
      // size: the one most of the line's characters use, so a drop cap or a footnote marker doesn't decide it
      return { runs, text: runsText(runs), x: l.x, xEnd: l.xEnd, y: l.y, size: [...l.sizes].sort((p, q) => q[1] - p[1])[0][0] };
    })
    .filter((l) => l.text);
}


/** The font size most characters in the document use. */
function dominantSize(pages) {
  const counts = new Map();
  for (const page of pages) {
    for (const line of page.lines) {
      counts.set(line.size, (counts.get(line.size) || 0) + line.text.length);
    }
  }
  const best = [...counts].sort((p, q) => q[1] - p[1])[0];
  return best ? best[0] : 12;
}

/**
 * Drops running headers, footers and page numbers: lines among the top two or
 * bottom two of a page that either repeat (digits ignored) on at least 30% of
 * pages, or are only a page number. At the top only body-size-or-smaller lines
 * count, so a chapter heading such as "1" stays; footers can be any size.
 */
function stripRunningLines(pages, bodySize) {
  const isSmall = (line) => line.size <= bodySize * 1.05;
  const shape = (text) => text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ');
  const edgeLines = (page) => {
    const byHeight = [...page.lines].sort((p, q) => q.y - p.y);
    const top = byHeight.slice(0, 2).filter(isSmall);
    const bottom = byHeight.length > 2 ? byHeight.slice(-2) : byHeight.slice(-1);
    return new Set([...top, ...bottom]);
  };

  const edges = pages.map(edgeLines);
  const counts = new Map();
  for (const set of edges) {
    for (const key of new Set([...set].map((l) => shape(l.text)))) {
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.3));
  pages.forEach((page, i) => {
    page.lines = page.lines.filter(
      (line) =>
        !edges[i].has(line) ||
        !(counts.get(shape(line.text)) >= threshold || PAGE_NUMBER.test(line.text))
    );
  });
}

// ----- blocks -----

function quantile(values, q) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((p, q2) => p - q2);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

/** Where body text starts and ends on a page, and its usual line spacing. */
function pageLayout(page, bodySize) {
  const body = page.lines.filter((l) => Math.abs(l.size - bodySize) <= bodySize * 0.1);
  const source = body.length ? body : page.lines;
  const gaps = [];
  for (let i = 1; i < body.length; i++) {
    const gap = body[i - 1].y - body[i].y;
    if (gap > 0 && gap < bodySize * 3) gaps.push(gap);
  }
  return {
    left: quantile(source.map((l) => l.x), 0.1) ?? 0,
    right: quantile(source.map((l) => l.xEnd), 0.9) ?? 0,
    gap: quantile(gaps, 0.5) ?? bodySize * 1.3,
  };
}

/**
 * A heading in body-size type: a short centred line with extra space above and
 * below ("Chapter 1" set in the body font). Needs letters or digits, so a scene
 * break ("* * *") stays a paragraph.
 */
function isStandaloneLine(page, i, layout, bodySize) {
  const line = page.lines[i];
  const above = page.lines[i - 1];
  const below = page.lines[i + 1];
  const em = bodySize;
  return (
    line.text.length <= 80 &&
    /[\p{L}\p{N}]/u.test(line.text) &&
    !/[.,;]$/.test(line.text) &&
    line.x - layout.left > em * 2 &&
    layout.right - line.xEnd > em * 2 &&
    (!above || above.y - line.y > layout.gap * 1.5) &&
    (!below || line.y - below.y > layout.gap * 1.5)
  );
}

function startsParagraph(block, prev, line, layout, bodySize) {
  if (!block || block.kind !== 'p' || !prev) return true;
  const em = bodySize;
  const indent = line.x - layout.left;
  const prevIndent = prev.line.x - prev.layout.left;
  // first-line indent (a block quote indents every line, so compare with the line before)
  if (indent > em * 0.8 && prevIndent < em * 0.5) return true;
  // the line before stopped short and ended a sentence, or was a centred line of its own
  const prevShort = prev.line.xEnd < prev.layout.right - em * 3;
  if (prevShort && (SENTENCE_END.test(prev.line.text) || prevIndent > em * 3)) return true;
  // extra space between paragraphs, same page only
  if (prev.pageIndex === line.pageIndex && prev.line.y - line.y > layout.gap * 1.5) return true;
  return false;
}

/** A list item goes on over lines indented past its marker (a hanging indent), with no extra space before. */
function continuesItem(block, prev, line, layout, bodySize) {
  if (block?.kind !== 'li' || !prev) return false;
  if (prev.pageIndex === line.pageIndex && prev.line.y - line.y > layout.gap * 1.5) return false;
  return line.x > block.markerX + bodySize * 0.5;
}

function joinRuns(runs, next) {
  // re-join a word hyphenated across lines ("begin-" + "ning")
  if (LINE_HYPHEN.test(runsText(runs)) && /^\p{Ll}/u.test(runsText(next))) {
    const last = runs[runs.length - 1];
    return [...runs.slice(0, -1), { ...last, text: last.text.slice(0, -1) }, ...next];
  }
  return [...runs, { text: ' ' }, ...next];
}

function listMarker(text) {
  const bullet = BULLET.exec(text);
  if (bullet) return { list: 'bullet', length: bullet[0].length };
  const numbered = NUMBERED.exec(text);
  if (numbered) return { list: 'ordered', length: numbered[0].length };
  return null;
}

function buildBlocks(pages, bodySize) {
  const blocks = [];
  let block = null;
  let prev = null; // { line, layout, pageIndex }
  let lastListId = 0;
  for (const page of pages) {
    const layout = pageLayout(page, bodySize);
    let dropCap = '';
    page.lines.forEach((raw, i) => {
      const line = { ...raw, pageIndex: page.index };
      const isHeading = line.size >= bodySize * 1.2 || isStandaloneLine(page, i, layout, bodySize);
      const key = page.index * PAGE_SPAN + Math.max(0, page.top - line.y - line.size);
      const start = (fields) => {
        block = { page: page.index, key, ...fields };
        blocks.push(block);
      };

      // one large letter before a line that starts mid-word is a drop cap
      const next = page.lines[i + 1];
      if (isHeading && /^\p{L}$/u.test(line.text) && next && /^\p{Ll}/u.test(next.text)) {
        dropCap = line.text;
        return;
      }

      const marker = isHeading ? null : listMarker(line.text);
      if (isHeading) {
        const joins =
          block?.kind === 'h' &&
          prev?.pageIndex === page.index &&
          Math.abs(block.size - line.size) < 0.6 &&
          prev.line.y - line.y > 0 &&
          prev.line.y - line.y <= line.size * 2;
        if (joins) block.runs = [...block.runs, { text: ' ' }, ...line.runs];
        else start({ kind: 'h', runs: line.runs, size: line.size });
      } else if (marker) {
        const listId = block?.kind === 'li' && block.list === marker.list ? block.listId : ++lastListId;
        start({ kind: 'li', list: marker.list, listId, markerX: line.x, runs: dropLeading(line.runs, marker.length) });
      } else if (continuesItem(block, prev, line, layout, bodySize)) {
        block.runs = joinRuns(block.runs, line.runs);
      } else {
        const runs = dropCap ? [{ text: dropCap }, ...line.runs] : line.runs;
        if (dropCap || startsParagraph(block, prev, line, layout, bodySize)) start({ kind: 'p', runs });
        else block.runs = joinRuns(block.runs, runs);
        dropCap = '';
      }
      prev = { line, layout, pageIndex: page.index };
    });
  }

  return blocks
    .map(({ kind, runs: raw, size, page, key, list, listId }) => {
      const runs = withoutNoteMarkers(normalizeRuns(raw.map((r) => ({ ...r, text: r.text.replace(/­/g, '') }))));
      const text = runsText(runs);
      // a long run of large type is an intro paragraph, not a heading
      const heading = kind === 'h' && text.length <= 200;
      return {
        kind: heading ? 'h' : kind === 'h' ? 'p' : kind,
        // a heading's look is the editor's to set
        runs: heading ? withoutMarks(runs, 'bold', 'italic') : runs,
        text,
        size,
        page,
        key,
        ...(kind === 'li' ? { list, listId } : {}),
      };
    })
    .filter((b) => b.text);
}

/** A book set mostly in bold or italic (a whole-italic novel) shouldn't come out all marked. */
function dropBookWideMarks(blocks) {
  let total = 0;
  const marked = { bold: 0, italic: 0 };
  for (const block of blocks) {
    if (block.kind === 'h') continue;
    for (const run of block.runs) {
      total += run.text.length;
      if (run.bold) marked.bold += run.text.length;
      if (run.italic) marked.italic += run.text.length;
    }
  }
  const drop = ['bold', 'italic'].filter((mark) => marked[mark] > total * 0.5);
  if (!drop.length) return blocks;
  return blocks.map((block) => ({ ...block, runs: withoutMarks(block.runs, ...drop) }));
}

/** The largest heading size becomes the editor's large heading (3), the rest small (5). */
function assignHeadingLevels(blocks) {
  const headings = blocks.filter((b) => b.kind === 'h');
  const largest = Math.max(...headings.map((b) => b.size));
  for (const b of headings) {
    b.level = b.size >= largest - 0.5 ? 3 : 5;
    b.rank = b.size; // bigger = more important, compared across headings
  }
}

// ----- outline -----

/**
 * Outline nodes: { id, title, key, children }. The key sits two body lines above
 * the link target, since some PDFs point at a heading's baseline, not its top.
 */
async function readOutline(pdf, pages, bodySize) {
  const items = await pdf.getOutline().catch(() => null);
  if (!items?.length) return [];

  let lastId = 0;
  const resolve = async (item) => {
    const id = ++lastId;
    let pageIndex = null;
    let y = null;
    try {
      let dest = item.dest;
      if (typeof dest === 'string') dest = await pdf.getDestination(dest);
      if (Array.isArray(dest) && dest[0] != null) {
        pageIndex = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
        const mode = dest[1]?.name;
        if (mode === 'XYZ' && typeof dest[3] === 'number') y = dest[3];
        else if ((mode === 'FitH' || mode === 'FitBH') && typeof dest[2] === 'number') y = dest[2];
      }
    } catch {
      // a broken or external link: no position
    }
    const children = [];
    for (const child of item.items || []) children.push(await resolve(child));
    const placed = children.filter((c) => c.pageIndex != null);
    if (pageIndex == null && placed.length) {
      pageIndex = placed[0].pageIndex;
      y = null;
      return { id, title: tidy(item.title), pageIndex, key: placed[0].key, children: placed };
    }
    const top = pages[pageIndex]?.top;
    const offset = y == null || top == null ? 0 : Math.max(0, top - y - bodySize * 2);
    return { id, title: tidy(item.title), pageIndex, key: pageIndex * PAGE_SPAN + offset, children: placed };
  };

  const nodes = [];
  for (const item of items) nodes.push(await resolve(item));
  return tidyNodes(nodes.filter((n) => n.pageIndex != null && n.pageIndex < pages.length));
}

// bookmarks word processors add on their own (LibreOffice, Word), not chapters
const MACHINE_BOOKMARK = /^(__RefHeading__|_Toc\d|_Ref\d|_Hlk\d|_GoBack$|Bookmark\d*$)/;

/** Drops machine bookmarks (their children move up) and entries that repeat the place of the one before. */
function tidyNodes(nodes) {
  const kept = [];
  for (const node of nodes) {
    node.children = tidyNodes(node.children);
    if (MACHINE_BOOKMARK.test(node.title) || !node.title) {
      kept.push(...node.children);
      continue;
    }
    const before = kept[kept.length - 1];
    const samePlace =
      before && Math.abs(before.key - node.key) < 2 && !node.children.length;
    if (!samePlace) kept.push(node);
  }
  return kept;
}

const tidy = (title) => clean(title || '').replace(/\s+/g, ' ').trim();
