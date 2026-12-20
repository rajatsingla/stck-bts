/**
 * The chapter list is a sorted list of *starts* ("entries"), each a block key. A
 * chapter is every block from its start up to the next start, whether or not that
 * next one is included, so leaving an entry out skips its text instead of folding
 * it into its neighbour. Merging removes a start, which does fold the text in.
 *
 * entry = { id, title, key, node, group, include }
 *   title: without the book's own chapter number; ours goes in front when posted
 *   node:  the table-of-contents node it came from, if any (Split uses its children)
 *   group: entries split from one chapter share it, and are numbered n.1, n.2, ...
 */
// both readers key blocks as (page or file) * SPAN + position within it
const SPAN = 100000;
const LEFT_OUT = /^(front matter|cover|title page|half[- ]title|contents|table of contents|copyright|dedication|epigraph|also by|other books|praise for|about the (author|publisher)|acknowledg|index|bibliography)\b/i;
const MIN_WORDS = 30;
// longer included chapters are split into parts when the book is opened
const MAX_WORDS = 2500;
// "* * *", "#", "~~~", "—": a scene break, a natural place to split
const SCENE_BREAK = /^[\s*#~•·◆◇✦❖⁂—–-]{1,20}$/u;

// the book's own number at the start of a title: "Chapter 4 — ", "CHAPITRE IV : ", "Chapter One. ", "4. "
const WORD_NUMBER = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty';
const OWN_NUMBER = new RegExp(
  `^(?:(?:chapter|chapitre|cap[ií]tulo|kapitel)\\s+(?:\\d{1,3}|[ivxlc]{1,7}|${WORD_NUMBER})\\b|\\d{1,3}(?=\\s*[.):\u2013\u2014-]))[\\s.:)\u2013\u2014-]*`,
  'i'
);

/** "Chapter 4 — The Storm" -> "The Storm"; "Chapter 4" -> "" (posted as "Chapter n"). */
export const withoutOwnNumber = (title) => title.replace(OWN_NUMBER, '').trim();

let lastId = 0;
let lastGroup = 0;
function makeEntry({ title, key, node = null, group = ++lastGroup }) {
  return { id: ++lastId, title: withoutOwnNumber(title), key, node, group, include: true };
}

const sorted = (entries) => [...entries].sort((a, b) => a.key - b.key);

export function initialEntries(book) {
  let nodes = book.outline;
  // one root holding everything (usually the book title): its children are the chapters
  while (nodes.length === 1 && nodes[0].children.length > 1) nodes = nodes[0].children;

  const candidates = [
    ['outline', () => nodes.map((node) => fromNode(node))],
    // an EPUB file is usually one chapter; PDF sections are blind 10-page cuts, the last resort
    ...(book.kind === 'epub' ? [['sections', () => book.sections.map(makeEntry)]] : []),
    ['headings', () => entriesFromHeadings(book)],
    ['sections', () => book.sections.map(makeEntry)],
  ];
  let entries = [];
  let source = '';
  for (const [name, build] of candidates) {
    entries = build();
    source = name;
    if (entries.length) break;
  }
  entries = joinEmptyLeads(book, sorted(entries));

  // text before the first start (cover, title page) gets its own entry, left out
  const first = book.blocks[0];
  if (first && (!entries.length || first.key < entries[0].key)) {
    entries.unshift(makeEntry({ title: 'Front matter', key: first.key }));
  }
  applyDefaults(book, entries, entries);
  return { entries: splitLong(book, entries), source };
}

/** Included chapters over MAX_WORDS split into the fewest parts that fit, as n.1, n.2, ... */
function splitLong(book, entries) {
  let next = entries;
  for (const chapter of computeChapters(book, entries)) {
    if (!chapter.entry.include || chapter.words <= MAX_WORDS) continue;
    for (const at of cutPoints(chapter.blocks)) next = splitAt(next, chapter.entry.id, chapter.blocks[at].key);
  }
  return next;
}

/**
 * Block indexes to cut at so every part is at most MAX_WORDS, parts about equal,
 * each cut pulled to a nearby heading or scene break when there is one.
 */
function cutPoints(blocks) {
  const words = blocks.map((b) => b.text.match(/\S+/g)?.length || 0);
  // before[i]: words in blocks 0..i-1
  const before = [0];
  for (const w of words) before.push(before[before.length - 1] + w);
  const total = before[blocks.length];
  let parts = Math.ceil(total / MAX_WORDS);
  const slack = (total / parts) * 0.15;
  const cuts = [];
  let start = 0;
  for (; parts > 1; parts--) {
    const base = before[start];
    const target = (total - base) / parts;
    // this part fits, and what is left still fits in the parts after it
    const low = Math.max(target - slack, total - base - MAX_WORDS * (parts - 1));
    const high = Math.min(target + slack, MAX_WORDS);
    let best = null;
    let bestScore = Infinity;
    for (let i = start + 1; i < blocks.length; i++) {
      const size = before[i] - base;
      if (size > high && best != null) break;
      const fits = size >= low && size <= high;
      const natural = blocks[i].kind === 'h' || isSceneBreak(blocks[i - 1]);
      // anything that fits beats anything that doesn't; a natural break beats a plain one
      const score = Math.abs(size - target) / slack - (fits ? 10 : 0) - (fits && natural ? 2 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best == null) break;
    cuts.push(best);
    start = best;
  }
  return cuts;
}

/**
 * A TOC entry whose only child sits on the same page or in the same file is a
 * label with the chapter's real title under it: "Chapter 1" > "The Wife Who Came
 * Back" becomes one entry, "Chapter 1: The Wife Who Came Back".
 */
function fromNode(node, group) {
  const only = node.children.length === 1 ? node.children[0] : null;
  if (only && !only.children.length && Math.floor(only.key / SPAN) === Math.floor(node.key / SPAN)) {
    const title = normal(only.title).includes(normal(node.title)) ? only.title : `${node.title}: ${only.title}`;
    return makeEntry({ title, key: node.key, group });
  }
  return makeEntry({ title: node.title, key: node.key, node, group });
}

/**
 * Tables of contents often list a label and the chapter title as two entries at
 * the same place ("Chapter 1", then "Eleven Years Outside a Locked Door"). An entry
 * with no text of its own, followed by another on the same page or in the same
 * file, is folded into it: "Chapter 1: Eleven Years Outside a Locked Door".
 */
function joinEmptyLeads(book, entries) {
  const chapters = computeChapters(book, entries);
  const kept = [];
  entries.forEach((entry, i) => {
    const next = entries[i + 1];
    const joins =
      next &&
      chapters[i].words === 0 &&
      !entry.node?.children.length &&
      Math.floor(entry.key / SPAN) === Math.floor(next.key / SPAN);
    if (!joins) {
      kept.push(entry);
      return;
    }
    if (!normal(next.title).includes(normal(entry.title))) next.title = `${entry.title}: ${next.title}`;
    next.key = entry.key; // start at the label, so its heading isn't left in the chapter before
  });
  return kept;
}

/** The most prominent heading kind that appears at least twice marks chapter starts. */
function entriesFromHeadings(book) {
  const headings = book.blocks.filter((b) => b.kind === 'h');
  const counts = new Map();
  for (const h of headings) counts.set(Math.round(h.rank), (counts.get(Math.round(h.rank)) || 0) + 1);
  const rank = [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[0] - a[0])[0]?.[0];
  if (rank == null) return [];
  return headings
    .filter((h) => Math.round(h.rank) === rank)
    .map((h) => makeEntry({ title: h.text.replace(/\n/g, ' '), key: h.key }));
}

function applyDefaults(book, entries, fresh) {
  for (const chapter of computeChapters(book, entries)) {
    if (!fresh.includes(chapter.entry)) continue;
    chapter.entry.include = chapter.words >= MIN_WORDS && !LEFT_OUT.test(chapter.entry.title);
  }
}

// ----- content -----

const normal = (text) => text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
export const isSceneBreak = (block) => block.kind === 'p' && SCENE_BREAK.test(block.text) && /\S/.test(block.text);

/**
 * Leading headings that are only the book's number ("Chapter 1") or repeat the
 * title ("The Beginning") go: the numbered title is the post title.
 */
function dropTitleHeadings(blocks, title) {
  const target = normal(title);
  let start = 0;
  while (start < Math.min(blocks.length, 3) && blocks[start].kind === 'h') {
    const heading = blocks[start].text.replace(/\n/g, ' ');
    const text = normal(withoutOwnNumber(heading));
    const repeats = text && target && (target.includes(text) || text.includes(target));
    if (!repeats && !(normal(heading) && !text)) break;
    start++;
  }
  return blocks.slice(start);
}

/** A scene break at either end of a chapter is left over from a split. */
function trimSceneBreaks(blocks) {
  let start = 0;
  let end = blocks.length;
  while (start < end && isSceneBreak(blocks[start])) start++;
  while (end > start && isSceneBreak(blocks[end - 1])) end--;
  return blocks.slice(start, end);
}

const countWords = (blocks) => blocks.reduce((sum, b) => sum + (b.text.match(/\S+/g)?.length || 0), 0);

/** [{ entry, blocks, words, firstPage, lastPage }] in entry order. Entries must be sorted. */
export function computeChapters(book, entries) {
  const chapters = entries.map((entry) => ({ entry, blocks: [] }));
  let current = -1;
  for (const block of book.blocks) {
    while (current + 1 < entries.length && block.key >= entries[current + 1].key) current++;
    if (current >= 0) chapters[current].blocks.push(block);
  }
  return chapters.map((chapter) => {
    const blocks = trimSceneBreaks(dropTitleHeadings(chapter.blocks, chapter.entry.title));
    return {
      ...chapter,
      blocks,
      words: countWords(blocks),
      firstPage: chapter.blocks[0]?.page,
      lastPage: chapter.blocks[chapter.blocks.length - 1]?.page,
    };
  });
}

/**
 * Chapter numbers among the included chapters: "3", or "3.1", "3.2" for the
 * parts of a chapter that was split. -> Map(entry id -> label)
 */
export function chapterNumbers(chapters) {
  const included = chapters.filter((c) => c.entry.include);
  const groupSize = new Map();
  for (const c of included) groupSize.set(c.entry.group, (groupSize.get(c.entry.group) || 0) + 1);
  const labels = new Map();
  let number = 0;
  let part = 0;
  let group = null;
  for (const c of included) {
    if (c.entry.group !== group) {
      number++;
      part = 0;
      group = c.entry.group;
    }
    part++;
    labels.set(c.entry.id, groupSize.get(group) > 1 ? `${number}.${part}` : `${number}`);
  }
  return labels;
}

/**
 * The names chapters are posted under -> Map(entry id -> name):
 * "1. The Storm", "2.1 The Long Road", "2.2 The Long Road", or "Chapter 3" when
 * the title was only a number.
 */
export function publishedTitles(chapters, numbers) {
  const titles = new Map();
  for (const { entry } of chapters) {
    const label = numbers.get(entry.id);
    if (!label) continue;
    const title = entry.title.trim();
    titles.set(entry.id, title ? `${titlePrefix(label)} ${title}` : untitledName(label));
  }
  return titles;
}

/** What goes before the title: "1." for a chapter, "2.1" for a part. */
export const titlePrefix = (label) => (label.includes('.') ? label : `${label}.`);
/** The name of a chapter with no title of its own. */
export const untitledName = (label) => `Chapter ${label}`;

// ----- split and merge (each returns a new list) -----

const tocChildren = (entry, entries) => {
  const children = entry.node?.children || [];
  if (children.length < 2) return [];
  const present = new Set(entries.map((e) => e.node?.id));
  return children.some((c) => present.has(c.id)) ? [] : children;
};

/** What Split will do for this chapter, for its button: 'sections' (n), 'half', or null. */
export function splitKind(chapter, entries) {
  const children = tocChildren(chapter.entry, entries);
  if (children.length) return { kind: 'sections', count: children.length };
  return splitPoint(chapter.blocks) == null ? null : { kind: 'half' };
}

/**
 * One click: a chapter with table-of-contents sections splits into them;
 * otherwise it splits in two near the middle, preferring a heading or scene
 * break. The new parts keep the chapter's number (n.1, n.2).
 */
export function split(book, entries, id) {
  const entry = entries.find((e) => e.id === id);
  if (!entry) return entries;
  const children = tocChildren(entry, entries);
  if (children.length) {
    const parts = children.map((node) => fromNode(node, entry.group));
    const next = sorted([...entries, ...parts]);
    applyDefaults(book, next, [entry, ...parts]);
    return next;
  }
  const chapter = computeChapters(book, entries).find((c) => c.entry.id === id);
  const at = splitPoint(chapter.blocks);
  return at == null ? entries : splitAt(entries, id, chapter.blocks[at].key);
}

/** Start a new part of chapter `id` at the block with this key ("Split here" in the preview). */
export function splitAt(entries, id, key) {
  const entry = entries.find((e) => e.id === id);
  if (!entry || key <= entry.key || entries.some((e) => e.key === key)) return entries;
  const part = makeEntry({ title: entry.title, key, group: entry.group });
  part.include = entry.include;
  return sorted([...entries, part]);
}

/** Fold a chapter into the one before it. */
export function mergeIntoPrevious(entries, id) {
  const index = entries.findIndex((e) => e.id === id);
  if (index <= 0) return entries;
  return entries.filter((e) => e.id !== id);
}

/** The block index nearest the middle by words, pulled towards a heading or scene break. */
function splitPoint(blocks) {
  if (blocks.length < 2) return null;
  const words = blocks.map((b) => b.text.match(/\S+/g)?.length || 0);
  const total = words.reduce((a, b) => a + b, 0) || 1;
  let before = words[0];
  let best = null;
  let bestScore = Infinity;
  for (let i = 1; i < blocks.length; i++) {
    const balance = Math.abs(before / total - 0.5);
    const natural = blocks[i].kind === 'h' || isSceneBreak(blocks[i - 1]);
    const score = natural && balance < 0.2 ? balance - 0.3 : balance;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
    before += words[i];
  }
  return best;
}
