/**
 * Reads an EPUB (2 or 3) into the same shape the PDF reader gives:
 *
 *   { kind: 'epub', title, fingerprint, blocks, outline, sections, coverImage() }
 *
 * Block keys are spine position * ITEM_SPAN + block index within that file, so a
 * table-of-contents link "chapter3.xhtml#sec2" becomes a key too.
 *
 * Carried over: paragraphs, headings (h1/h2 -> large, h3-h6 -> small), bold and
 * italic (tags, inline styles and simple CSS classes), line breaks, lists (ul/ol)
 * and block quotes. A <hr> becomes a scene break. Not carried over: images,
 * tables, links, footnote markers.
 */
import { strFromU8, unzipSync } from 'fflate';
import { LINE_BREAK, normalizeRuns, runsText, withoutMarks, withoutNoteMarkers } from '../runs.js';

export const ITEM_SPAN = 100000;

const HEADING = /^h([1-6])$/;
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'center', 'dd', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre',
  'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);
const SKIP = new Set(['head', 'script', 'style', 'template', 'noscript', 'rt', 'rp', 'svg', 'math', 'img']);
const BOLD_TAGS = new Set(['b', 'strong']);
const ITALIC_TAGS = new Set(['i', 'em', 'cite', 'dfn', 'var']);

export async function readEpub(file, onProgress) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const zip = unzipSync(bytes);
  const read = (path) => {
    const data = zip[path];
    if (!data) throw new Error(`the EPUB has no ${path}`);
    return data;
  };
  const parse = (path) => parseMarkup(strFromU8(read(path)));

  const opfPath = elements(parse('META-INF/container.xml'), 'rootfile')[0]?.getAttribute('full-path');
  if (!opfPath) throw new Error('not an EPUB (no package file)');
  const opf = parse(opfPath);

  const manifest = new Map();
  for (const item of elements(opf, 'item')) {
    manifest.set(item.getAttribute('id'), {
      path: resolve(opfPath, item.getAttribute('href') || '').path,
      type: item.getAttribute('media-type') || '',
      properties: (item.getAttribute('properties') || '').split(/\s+/),
    });
  }
  const spineElement = elements(opf, 'spine')[0];
  const spine = elements(opf, 'itemref')
    .map((ref) => manifest.get(ref.getAttribute('idref')))
    .filter((item) => item && zip[item.path] && /x?html/.test(item.type));

  // bold / italic set by class in the book's stylesheets (calibre and InDesign exports do this)
  const css = new Map();
  for (const item of manifest.values()) {
    if (item.type === 'text/css' && zip[item.path]) cssClassStyles(strFromU8(zip[item.path]), css);
  }

  // ----- text -----
  const blocks = [];
  const anchors = new Map(); // "path#id" and "path" -> key
  const sections = [];
  spine.forEach((item, index) => {
    const markup = parse(item.path);
    const body = elements(markup, 'body')[0] || markup.documentElement;
    for (const style of elements(markup, 'style')) cssClassStyles(style.textContent || '', css);
    const { blocks: itemBlocks, ids } = readBody(body, css);
    const base = index * ITEM_SPAN;
    anchors.set(item.path, base);
    for (const [id, at] of ids) anchors.set(`${item.path}#${id}`, base + at);
    itemBlocks.forEach((block, i) => blocks.push({ ...block, key: base + i }));
    if (itemBlocks.length) {
      const heading = itemBlocks.find((b) => b.kind === 'h');
      sections.push({ key: base, title: heading?.text.replace(/\n/g, ' ') || `Section ${sections.length + 1}` });
    }
    onProgress?.(index + 1, spine.length);
  });

  // ----- table of contents: EPUB 3 nav, else EPUB 2 NCX -----
  let lastId = 0;
  const toNode = (title, target, children) => {
    const key = anchors.get(target) ?? anchors.get(target.split('#')[0]);
    return { id: ++lastId, title: tidy(title), key, children: children.filter((c) => c.key != null) };
  };
  let outline = [];
  const navItem = [...manifest.values()].find((item) => item.properties.includes('nav'));
  if (navItem && zip[navItem.path]) {
    const nav = parse(navItem.path);
    const navs = elements(nav, 'nav');
    const toc = navs.find((n) => /\btoc\b/.test(n.getAttribute('epub:type') || n.getAttributeNS?.('http://www.idpf.org/2007/ops', 'type') || '')) || navs[0];
    const list = toc && childElements(toc).find((c) => nameOf(c) === 'ol');
    const walk = (ol) =>
      childElements(ol)
        .filter((li) => nameOf(li) === 'li')
        .map((li) => {
          const link = childElements(li).find((c) => nameOf(c) === 'a' || nameOf(c) === 'span');
          const sub = childElements(li).find((c) => nameOf(c) === 'ol');
          const href = link?.getAttribute('href');
          const children = sub ? walk(sub) : [];
          if (!href) return { id: ++lastId, title: tidy(link?.textContent), key: children[0]?.key, children };
          const target = resolve(navItem.path, href);
          return toNode(link.textContent, target.fragment ? `${target.path}#${target.fragment}` : target.path, children);
        });
    if (list) outline = walk(list);
  }
  const ncxItem = manifest.get(spineElement?.getAttribute('toc')) ||
    [...manifest.values()].find((item) => item.type === 'application/x-dtbncx+xml');
  if (!outline.some((n) => n.key != null) && ncxItem && zip[ncxItem.path]) {
    const ncx = parse(ncxItem.path);
    const walk = (parent) =>
      childElements(parent)
        .filter((c) => nameOf(c) === 'navpoint')
        .map((point) => {
          const label = elements(point, 'text')[0]?.textContent;
          const src = elements(point, 'content')[0]?.getAttribute('src') || '';
          const target = resolve(ncxItem.path, src);
          return toNode(label, target.fragment ? `${target.path}#${target.fragment}` : target.path, walk(point));
        });
    const navMap = elements(ncx, 'navMap')[0];
    if (navMap) outline = walk(navMap);
  }
  outline = outline.filter((n) => n.key != null);

  // ----- cover image -----
  const coverId = elements(opf, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
  const coverItem =
    [...manifest.values()].find((item) => item.properties.includes('cover-image')) ||
    manifest.get(coverId) ||
    [...manifest.values()].find((item) => item.type.startsWith('image/') && /cover/i.test(item.path));
  const coverBytes = coverItem?.type.startsWith('image/') ? zip[coverItem.path] : null;

  const title = elements(opf, 'title')[0]?.textContent;
  return {
    kind: 'epub',
    title: tidy(title),
    fingerprint: `epub-${hash(bytes)}`,
    blocks,
    outline,
    sections,
    coverImage: async () => (coverBytes ? new Blob([coverBytes], { type: coverItem.type }) : null),
    destroy: () => {},
  };
}

// ----- body -> blocks -----

/**
 * -> { blocks, ids }. blocks: { kind: 'p' | 'h' | 'li' | 'quote', runs, text, ... };
 * ids: element id -> index of the block it starts at (for table-of-contents links).
 */
function readBody(body, css) {
  const blocks = [];
  const ids = new Map();
  let pending = []; // ids seen before their first block
  let lastListId = 0;
  let lastQuoteId = 0;

  const emit = (block, nodes) => {
    const runs = withoutNoteMarkers(normalizeRuns(block.runs));
    const text = runsText(runs);
    if (!text) return;
    for (const id of pending) ids.set(id, blocks.length);
    pending = [];
    for (const node of nodes) {
      if (node.nodeType !== 1) continue;
      if (node.getAttribute('id')) ids.set(node.getAttribute('id'), blocks.length);
      for (const inner of node.querySelectorAll('[id]')) ids.set(inner.getAttribute('id'), blocks.length);
    }
    blocks.push({ ...block, runs, text });
  };

  const isBlock = (node) => node.nodeType === 1 && (BLOCK_TAGS.has(nameOf(node)) || HEADING.test(nameOf(node)));

  // quote: the id of the <blockquote> the walk is inside, if any
  const walk = (el, quote = null) => {
    const tag = nameOf(el);
    if (SKIP.has(tag)) return;
    const id = el.getAttribute('id');
    if (id) pending.push(id);

    const heading = HEADING.exec(tag);
    if (heading) {
      const level = Number(heading[1]);
      // a heading's look is the editor's to set: no marks, no line breaks
      const runs = withoutMarks(inlineRuns([el], {}, css), 'bold', 'italic').map((r) => ({ ...r, text: r.text.replace(/\n/g, ' ') }));
      emit({ kind: 'h', runs, level: level <= 2 ? 3 : 5, rank: 7 - level }, [el]);
      return;
    }
    if (tag === 'hr') {
      emit({ kind: 'p', runs: [{ text: '* * *' }] }, [el]); // a scene break
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      const list = tag === 'ol' ? 'ordered' : 'bullet';
      const listId = ++lastListId;
      const base = inheritedStyle(el, css);
      for (const item of el.children) {
        if (nameOf(item) !== 'li') {
          walk(item, quote);
          continue;
        }
        if (item.getAttribute('id')) pending.push(item.getAttribute('id'));
        const nested = [...item.children].filter((c) => nameOf(c) === 'ul' || nameOf(c) === 'ol');
        const own = [...item.childNodes].filter((c) => !nested.includes(c));
        emit({ kind: 'li', list, listId, runs: inlineRuns(own, { ...base, ...elementStyle(item, css) }, css) }, own);
        nested.forEach((child) => walk(child, quote)); // nested lists come out flat, after their item
      }
      return;
    }
    if (tag === 'blockquote') quote = ++lastQuoteId;
    const paragraph = quote ? { kind: 'quote', quoteId: quote } : { kind: 'p' };

    const children = [...el.childNodes];
    if (tag !== 'body' && !children.some(isBlock)) {
      emit({ ...paragraph, runs: inlineRuns([el], inheritedStyle(el.parentNode, css), css) }, [el]);
      return;
    }
    // a container: inline runs between its block children are paragraphs of their own
    let run = [];
    const flush = () => {
      if (run.length) emit({ ...paragraph, runs: inlineRuns(run, inheritedStyle(el, css), css) }, run);
      run = [];
    };
    for (const child of children) {
      if (isBlock(child)) {
        flush();
        walk(child, quote);
      } else if (child.nodeType === 1 || child.nodeType === 3) {
        run.push(child);
      }
    }
    flush();
  };

  walk(body);
  for (const id of pending) ids.set(id, blocks.length);
  return { blocks, ids };
}

/** Raw runs (see runs.js) for inline content, starting from the style `base`. */
function inlineRuns(nodes, base, css) {
  const runs = [];
  const visit = (node, style) => {
    if (node.nodeType === 3) {
      runs.push({ text: node.data, bold: Boolean(style.bold), italic: Boolean(style.italic) });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = nameOf(node);
    if (tag === 'br') {
      runs.push({ text: LINE_BREAK });
      return;
    }
    if (SKIP.has(tag) || isNoteMarker(node)) return;
    // a block inside inline content (<p> in an <li>) starts a new line
    if (BLOCK_TAGS.has(tag) && runs.length) runs.push({ text: LINE_BREAK });
    const own = { ...style, ...elementStyle(node, css) };
    node.childNodes.forEach((child) => visit(child, own));
  };
  nodes.forEach((node) => visit(node, base));
  return runs;
}

/** Footnote references ("¹", "[10]", <a epub:type="noteref">) would glue numbers onto words. */
function isNoteMarker(node) {
  if (/\bnoteref\b/.test(node.getAttribute('epub:type') || '')) return true;
  if (node.getAttribute('role') === 'doc-noteref') return true;
  return nameOf(node) === 'sup' && /^[\s\d*†‡§[\]]+$/.test(node.textContent || '');
}

/** Bold / italic an element sets itself: its tag, its classes, its style attribute. */
function elementStyle(el, css) {
  const tag = nameOf(el);
  const style = {};
  if (BOLD_TAGS.has(tag)) style.bold = true;
  if (ITALIC_TAGS.has(tag)) style.italic = true;
  for (const name of (el.getAttribute('class') || '').split(/\s+/)) {
    if (css.has(name)) Object.assign(style, css.get(name));
  }
  const inline = el.getAttribute('style');
  if (inline) Object.assign(style, declarationStyle(inline));
  return style;
}

/** The style an element's ancestors hand down to it (a <div class="italic"> around paragraphs). */
function inheritedStyle(el, css) {
  const chain = [];
  for (let node = el; node && node.nodeType === 1 && nameOf(node) !== 'html'; node = node.parentNode) chain.unshift(node);
  return chain.reduce((style, node) => ({ ...style, ...elementStyle(node, css) }), {});
}

/** `.name { font-style: italic }` and `span.name { font-weight: bold }` rules -> Map(class -> style). */
function cssClassStyles(text, into) {
  const rules = text.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, selectors, body] of rules.matchAll(/([^{}@;]+)\{([^{}]*)\}/g)) {
    const style = declarationStyle(body);
    if (!('bold' in style) && !('italic' in style)) continue;
    for (const selector of selectors.split(',')) {
      const match = /^\s*[a-z0-9]*\.([\w-]+)\s*$/i.exec(selector);
      if (match) into.set(match[1], { ...into.get(match[1]), ...style });
    }
  }
  return into;
}

function declarationStyle(text) {
  const style = {};
  const weight = /font-weight\s*:\s*([\w-]+)/i.exec(text)?.[1].toLowerCase();
  if (weight) style.bold = /^(bold|bolder|[6-9]00)$/.test(weight);
  const fontStyle = /font-style\s*:\s*([\w-]+)/i.exec(text)?.[1].toLowerCase();
  if (fontStyle) style.italic = fontStyle === 'italic' || fontStyle === 'oblique';
  const font = /(?:^|[;{\s])font\s*:\s*([^;]+)/i.exec(text)?.[1];
  if (font) {
    if (/\b(italic|oblique)\b/i.test(font)) style.italic = true;
    if (/\b(bold|bolder|[6-9]00)\b/i.test(font)) style.bold = true;
  }
  return style;
}

// ----- helpers -----

function parseMarkup(text) {
  const parser = new DOMParser();
  const xml = parser.parseFromString(text, 'application/xhtml+xml');
  if (!xml.getElementsByTagName('parsererror').length) return xml;
  return parser.parseFromString(text, 'text/html'); // not well-formed: read it as HTML
}

/** An element's name without namespace prefix, lower case: "dc:title" -> "title", "navPoint" -> "navpoint". */
const nameOf = (el) => (el.localName || el.tagName || '').split(':').pop().toLowerCase();

/** Elements by name, whatever their namespace prefix (dc:title, opf:item, ...). */
function elements(root, name) {
  return [...root.querySelectorAll('*')].filter((el) => nameOf(el) === name.toLowerCase());
}

const childElements = (el) => [...el.children];

/** A zip path and fragment for an href relative to the file it appears in. */
function resolve(from, href) {
  const url = new URL(href, `https://epub.invalid/${from}`);
  return { path: decodeURIComponent(url.pathname.slice(1)), fragment: decodeURIComponent(url.hash.slice(1)) };
}

const tidy = (text) => (text || '').replace(/\s+/g, ' ').trim();

/** FNV-1a over the file, to recognise the same book on a later run. */
function hash(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}-${bytes.length}`;
}
