/**
 * Styled text: a block's content is a list of runs, { text, bold, italic }.
 * A line break inside a paragraph (EPUB <br>, verse) is "\n" in a run's text.
 *
 * Readers collect raw runs (any whitespace, LINE_BREAK for a hard break) and pass
 * them through normalizeRuns, which collapses whitespace across run boundaries.
 * A run with neither `bold` nor `italic` set (the space a reader adds between two
 * lines) takes the style of the text before it, so an italic passage stays whole.
 */
export const LINE_BREAK = '\uE000'; // private-use marker, so whitespace collapsing keeps it

const sameStyle = (a, b) => Boolean(a.bold) === Boolean(b.bold) && Boolean(a.italic) === Boolean(b.italic);

/** Collapses whitespace (also across runs), turns LINE_BREAK into "\n", merges same-style runs. */
export function normalizeRuns(runs) {
  const chars = []; // [char, run style]
  for (const run of runs) {
    const neutral = !('bold' in run) && !('italic' in run);
    for (const raw of run.text) {
      const ch = raw === LINE_BREAK ? '\n' : /\s/.test(raw) ? ' ' : raw;
      const last = chars[chars.length - 1]?.[0];
      if (ch === ' ' && (last === undefined || last === ' ' || last === '\n')) continue;
      if (ch === '\n') {
        if (last === ' ') chars.pop();
        if (chars.length === 0 || chars[chars.length - 1][0] === '\n') continue;
      }
      chars.push([ch, neutral ? (chars[chars.length - 1]?.[1] ?? run) : run]);
    }
  }
  while (chars.length && /[ \n]/.test(chars[chars.length - 1][0])) chars.pop();

  const out = [];
  for (const [ch, style] of chars) {
    const last = out[out.length - 1];
    if (last && sameStyle(last, style)) last.text += ch;
    else out.push({ text: ch, bold: Boolean(style.bold), italic: Boolean(style.italic) });
  }
  return out;
}

export const runsText = (runs) => runs.map((r) => r.text).join('');

// "anxious.[10]", "iPhone).[11]": a bracketed number stuck to the text before it is a
// note reference; one after a space ("see [3]") may be part of the text and stays
const NOTE_MARKER = /(?<=[^\s[])\[\d{1,3}\]/gu;

/** Drops footnote reference markers, even when one spans runs. */
export function withoutNoteMarkers(runs) {
  const text = runsText(runs);
  const drop = new Set();
  for (const m of text.matchAll(NOTE_MARKER)) for (let i = 0; i < m[0].length; i++) drop.add(m.index + i);
  if (!drop.size) return runs;
  let at = 0;
  const out = runs.map((run) => {
    const kept = run.text.split('').filter((_, i) => !drop.has(at + i)).join('');
    at += run.text.length;
    return { ...run, text: kept };
  });
  return normalizeRuns(out.filter((r) => r.text));
}

/** Drops a mark from every run (a heading's own weight, or a whole book set in italic). */
export const withoutMarks = (runs, ...marks) =>
  normalizeRuns(runs.map((r) => ({ ...r, ...Object.fromEntries(marks.map((m) => [m, false])) })));

/** Removes `count` characters from the start of the runs (a list marker the list node will draw). */
export function dropLeading(runs, count) {
  const out = [];
  let left = count;
  for (const run of runs) {
    if (left >= run.text.length) {
      left -= run.text.length;
      continue;
    }
    out.push({ ...run, text: run.text.slice(left) });
    left = 0;
  }
  return normalizeRuns(out);
}
