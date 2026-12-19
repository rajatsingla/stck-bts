/**
 * Block JSON as the stck editor stores it (tiptap / ProseMirror, tiptap-editor
 * src/components/Article.vue):
 *   { type: 'doc', content: [featuredimage, ...blocks] }
 *
 * Only node and mark types that editor registers are written, or a post would not
 * open in it: paragraph, heading (levels 3 and 5), ordered_list > list_item >
 * paragraph, blockquote > paragraph, horizontal_rule, hard_break; marks bold and
 * italic. It has no bullet list, so bullet items are paragraphs starting "• ".
 * Block ids are 'b' + push id (tango src/utils/editor.ts generateBlockId).
 */
import { generatePushID } from './pushId.js';
import { isSceneBreak } from './chapters.js';

const blockId = () => `b${generatePushID()}`;

/** Runs -> text nodes with bold / italic marks; "\n" -> hard_break. */
function inline(runs) {
  return runs.flatMap((run) => {
    const marks = [...(run.bold ? [{ type: 'bold' }] : []), ...(run.italic ? [{ type: 'italic' }] : [])];
    return run.text.split('\n').flatMap((part, i) => [
      ...(i ? [{ type: 'hard_break' }] : []),
      ...(part ? [{ type: 'text', text: part, ...(marks.length ? { marks } : {}) }] : []),
    ]);
  });
}

const paragraph = (runs) => ({ type: 'paragraph', attrs: { id: blockId() }, content: inline(runs) });
const runsOf = (block) => block.runs ?? [{ text: block.text }];

/**
 * `image` is an upload response ({ image, fallback, meta }) or nothing.
 * A chapter's empty slot has src "" as the editor's getJSON() writes it; a story
 * always has the { image, fallback } object, as tango's createImageAttrs() does.
 */
export function featuredImage(image, { objectSrc = Boolean(image) } = {}) {
  return {
    type: 'featuredimage',
    attrs: {
      id: blockId(),
      src: objectSrc ? { image: image?.image || '', fallback: image?.fallback || '' } : '',
      alt: '',
      caption: '',
      height: image?.meta?.height || '',
      width: image?.meta?.width || '',
      prominent_color: image?.meta?.prominent_color || '',
    },
  };
}

/** blocks: [{ kind: 'p' | 'h' | 'li' | 'quote', runs, text, level, list, listId, quoteId }] from a reader. */
export function chapterDoc(blocks) {
  const content = [featuredImage()];
  let open = null; // the ordered_list or blockquote consecutive blocks are going into: { key, node }

  const into = (key, type) => {
    if (open?.key !== key) {
      // ordered_list carries start: 1 like the editor's getJSON() (blocks/OrderedList.js)
      const attrs = type === 'ordered_list' ? { start: 1, id: blockId() } : { id: blockId() };
      open = { key, node: { type, attrs, content: [] } };
      content.push(open.node);
    }
    return open.node.content;
  };

  for (const block of blocks) {
    if (!block.text.trim()) continue;
    if (block.kind === 'li' && block.list === 'ordered') {
      into(`list ${block.listId}`, 'ordered_list').push({ type: 'list_item', content: [paragraph(runsOf(block))] });
      continue;
    }
    if (block.kind === 'quote') {
      into(`quote ${block.quoteId}`, 'blockquote').push(paragraph(runsOf(block)));
      continue;
    }
    open = null;
    if (block.kind === 'h') {
      const text = block.text.replace(/\n/g, ' ');
      content.push({ type: 'heading', attrs: { id: blockId(), level: block.level || 3 }, content: [{ type: 'text', text }] });
    } else if (isSceneBreak(block)) {
      content.push({ type: 'horizontal_rule', attrs: { id: blockId() } });
    } else if (block.kind === 'li') {
      content.push(paragraph([{ text: '• ' }, ...runsOf(block)]));
    } else {
      content.push(paragraph(runsOf(block)));
    }
  }
  return { type: 'doc', content };
}

/** The story page: cover and description, as tango's story modal saves it. */
export function storyDoc(description, cover) {
  const paragraphs = (description || '')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((p) => paragraph([{ text: p }]));
  return { type: 'doc', content: [featuredImage(cover, { objectSrc: true }), ...paragraphs] };
}
