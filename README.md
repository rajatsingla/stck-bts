# Book to stck story

A browser-only tool. It turns a **PDF or EPUB** into a stck **story**
(`ptype: parent, subtype: story`) with one **chapter** post per chapter, using the same API calls
the tango editor makes. There is no backend of its own: the page calls
`https://api.stck.me/api/w` directly.

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # static files in dist/, servable from any folder or host
```

## Steps

1. **Connect.** Sign in to stck (see Auth).
2. **Choose a PDF or EPUB.** It is read in the browser. Nothing is uploaded until you publish.
3. **Review the chapters.** Each row has:
   - **Include** and an editable title, with the final name shown under it: "Posted as 2.1 The Long Road" (or "Not posted" when left out).
   - **Preview**, which opens the chapter beside the list. Hover a paragraph and click
     **✂ Split here** to start a new part there.
   - **Split**:
     - A chapter with sections in the table of contents splits into them ("Split into 4").
     - Any other chapter splits in two near the middle, at a heading or scene break when one is close.
   - **Merge ↑**, which joins the chapter with the one above. It also undoes a split.
4. **Story.**
   - Title and description.
   - Cover: the book's own (the EPUB cover image or the PDF's first page). Change, remove or restore it.
   - "Mark the story as complete".
   - "Publish now". Turn it off to leave everything as drafts.

## Chapter names

One rule: chapters are numbered **1, 2, 3** in posting order. The parts of a split chapter
are **1.1, 1.2**.

| Title in the list | Posted as |
| --- | --- |
| The Storm | 1. The Storm |
| The Long Road (split in two) | 2.1 The Long Road, 2.2 The Long Road |
| (empty: the book's title was only "Chapter 3") | Chapter 3 |

**The book's own numbers come off when it's read**, so they never clash with ours:

- "Chapter 4 — The Storm", "CHAPITRE IV : …", "Chapter One. …" and "4. The Storm" all become "The Storm".
- A heading that is only a number ("Chapter 1") is dropped from the top of the chapter.

## Auth

Reactor accepts only the raw session id in `Authorization` (no `Bearer`). It has no OAuth or
API keys. This tool can get the session id two ways:

- **Email or mobile and password**, through `POST signin`. This is the sign-in screen's form.
- **Bookmark**, for Google and Apple accounts, under "Signed in to stck with Google or Apple?".
  It's a "Send to book tool" link to drag to the bookmarks bar. Clicked on a signed-in stck.me
  page, it reads the `__s` cookie and opens this tool with the session in the URL fragment
  (`#token=…`). The tool removes it from the address bar at once.
  - This works because tango sets `__s` on `.stck.me` from JavaScript, so it isn't HttpOnly.
  - It doesn't work on a custom domain: that cookie is host-only and tied to one site.

The session id is kept in `sessionStorage`, so only this tab has it.

**It is the user's real stck.me session.** Reactor keeps one session per user, so signing in
here returns the same id the browser uses. "Sign out" in this tool only forgets it. Never call
reactor's `signout`: it ends every session the user has.

The site id comes from `GET users/me` → `site_id` (equal to the user id). The story link comes
from the `domain` field of `GET me`.

## How chapters are found

Both readers turn the book into one list of paragraphs and headings. Each block has a key:

- **PDF:** page × 100000 + its distance from the page top.
- **EPUB:** spine file × 100000 + its position in that file.

A chapter is the blocks between two start keys ([src/chapters.js](src/chapters.js)).

**Where the starts come from:**

1. **The table of contents.**
   - A PDF uses its outline, which can start a chapter mid-page.
   - An EPUB uses the EPUB 3 nav, or else the EPUB 2 NCX; `#fragment` links work.
   - A single root entry (usually the book title) is opened up automatically.
   - Word-processor bookmarks (`__RefHeading__…`, `_Toc…`, `Bookmark1`) are dropped.
   - A label entry with no text is folded into the entry after it on the same page or in the
     same file: "Chapter 1" plus "Eleven Years…" becomes "Chapter 1: Eleven Years…". The same
     happens when the label's only sub-entry is the chapter title.
2. **With no table of contents:**
   - EPUB: one chapter per file.
   - PDF: one per large heading, and failing that every 10 pages.

**Default selection.** Text before the first chapter becomes "Front matter", left out by default.
Chapters titled like Contents, Copyright, Dedication, Acknowledgements or Index, and chapters
with fewer than 30 words, are also left out by default. A heading that repeats the chapter
title is dropped from the chapter's top, because it is the post title.

**Rich text.** What is carried over is limited to what the stck editor supports
([src/blocks.js](src/blocks.js)); anything else would stop the post opening in it.

| In the book | Posted as |
| --- | --- |
| Paragraphs, line breaks inside one (verse) | `paragraph`, `hard_break` |
| Headings | `heading`, level 3 (large) or 5 (small), without bold / italic |
| **Bold**, *italic* | `bold`, `italic` marks |
| Numbered list | `ordered_list` > `list_item` > `paragraph` (each list starts at 1) |
| Bulleted list | paragraphs starting "• ": stck has no bullet list |
| Block quote (EPUB) | `blockquote` |
| Scene break ("* * *", EPUB `<hr>`) | `horizontal_rule` |

Not carried over: images, tables, links, underline, footnotes (EPUB footnote markers are
dropped so they don't stick to words).

**PDF text** ([src/pdf/extract.js](src/pdf/extract.js)):

- **Running headers, footers and page numbers are dropped.**
- **Paragraphs** are broken at a first-line indent, at a short line that ends a sentence, or at
  extra space. A word hyphenated across lines is joined again.
- **Headings** are lines at least 1.2× the body size, or a short centred line with space around it.
- **Bold and italic** come from the font names ("Garamond-Italic", "Arial-BoldMT").
  - A book set mostly in one of them (an all-italic novel) doesn't get that mark everywhere.
- **Lists** are lines starting with a bullet glyph (•, ▪, ●, …) or "1." / "1)", with the item
  continuing over lines indented past the marker. Dashes are not bullets: many languages open
  dialogue with them.
- **No OCR**, so scanned PDFs can't be read.

**EPUB text** ([src/epub/extract.js](src/epub/extract.js)):

- `h1`/`h2` become the large heading, `h3`–`h6` the small one.
- **Bold and italic** come from three places:
  - tags: `b`, `strong`, `i`, `em`, `cite`
  - `style` attributes
  - simple class rules in the book's CSS (`.italic { font-style: italic }`), which calibre and InDesign exports use
- **Lists** come from `ul` and `ol`. Nested lists come out flat, after their item.
- **Quotes** come from `blockquote`.

## Publishing ([src/publish.js](src/publish.js))

1. `POST {site}/posts` with `{ptype: 'parent', subtype: 'story'}`, plus `meta.post_completed`
   when marked complete.
   - With a cover: `POST sites/{site}/posts/{id}/images`, then `PATCH` the story blocks.
2. One `POST {site}/posts` per chapter, with `{ptype: 'chapter', subtype: 'rich', parent}`, one at
   a time in reading order. Reactor has no chapter-order field; chapters list by id.
3. With "Publish now": `POST {site}/posts/{id}/publish` per chapter, in order. Publishing the
   first chapter publishes the story.

All chapters are free. Change pricing in stck afterwards.

**Resuming.** Each step is saved in a `localStorage` journal keyed by site and book. If a run
stops, pressing the button again continues it.

- A chapter whose create call lost its answer is found among the story's drafts and reused.
- Change nothing between runs: the journal checks that the chapter names still match.

**Limits and errors.**

- Reactor allows 100 stories and 500 chapters per site per day, drafts included.
- The api.stck.me gateway adds CORS headers only to successful responses. So in the browser
  every error looks like a dropped connection, with no status or message.

## Files

| | |
| --- | --- |
| [src/load.js](src/load.js) | Opens a PDF or EPUB, renders the PDF cover |
| [src/pdf/extract.js](src/pdf/extract.js) | PDF → paragraphs and headings, outline |
| [src/epub/extract.js](src/epub/extract.js) | EPUB → paragraphs and headings, nav or NCX, cover image |
| [src/chapters.js](src/chapters.js) | Chapter starts: defaults, split, merge, numbering, posted names |
| [src/blocks.js](src/blocks.js) | Editor block JSON. `pushId.js` is copied from tiptap-editor. |
| [src/api.js](src/api.js) | Reactor calls |
| [src/auth.js](src/auth.js) | Session storage, `#token=` handoff, bookmarklet |
| [src/publish.js](src/publish.js) | Create and publish sequence, with the resume journal |
| [src/components/](src/components/) | Sign-in, chapter list, preview, story and publish panel |
