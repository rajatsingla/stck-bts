# Book to story

Browser-only tool that turns a **PDF or EPUB** into a stck **story** with one **chapter** post
per chapter. No backend: the page calls `https://api.stck.me/api/w` directly, with the same
requests tango makes.

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # static files in dist/, host anywhere
```

## Use

1. **Sign in** with email/mobile and password. For Google or Apple accounts, use the bookmark under "Signed in to stck with Google or Apple?".
2. **Choose a PDF or EPUB.** It's read in the browser; nothing is uploaded until you publish.
3. **Review chapters.** On each row:
   - **Include** the chapter and edit its title.
   - **Preview** it, and split from the preview with **✂ Split here**.
   - **Split** it into its table-of-contents sections, or in two near the middle.
   - **Merge ↑** it into the chapter above.
4. **Set up the story.** Title, description, cover, "Mark as complete", "Publish now" (off = drafts).

**Chapter names.** Chapters are numbered 1, 2, 3 in order, and split parts get 1.1, 1.2. The
book's own numbers are stripped. Each row shows its final title under the title box, for
example "Posted as 2.1 The Long Road". A chapter with no title is posted as "Chapter 3".

## How it works

- **Chapters** come from the table of contents (PDF outline, EPUB nav/NCX). Without one, an EPUB gets one chapter per file and a PDF one per large heading, or one per 10 pages.
- **Left out by default:** front matter, contents/copyright-style pages and chapters under 30 words.
- **Rich text** matches the stck editor schema ([src/blocks.js](src/blocks.js)):
  - Paragraphs, line breaks, headings (level 3/5), bold, italic, numbered lists, quotes and scene breaks.
  - Bullets become "• " paragraphs, since the editor has no bullet list.
  - Images, tables, links and footnotes are dropped.
- **PDF reading:**
  - Running headers, footers and page numbers are removed.
  - Bold and italic come from font names.
  - No OCR: scanned PDFs don't work.

## Auth

- **How reactor authenticates:**
  - It takes the raw session id in `Authorization`, with no `Bearer` prefix.
  - The password form calls `POST signin`.
  - The bookmark reads the `__s` cookie on stck.me and hands it over in `#token=`. This doesn't work on custom domains.
- **Where the token lives:** in `sessionStorage`, for this tab only.
- **It's the user's real session.** "Sign out" here only forgets it. Never call reactor's `signout`, which ends every session the user has.
- **Site:** the site id is `site_id` from `GET users/me`. The site link comes from `GET me` → `domain`.

## Publishing ([src/publish.js](src/publish.js))

1. **Create the story:** `ptype: parent, subtype: story`, with `meta.post_completed` if marked complete. Then upload the cover and patch the story's blocks.
2. **Create the chapters** one by one in reading order: `ptype: chapter, subtype: rich, parent`. Reactor has no order field, so chapters list by id.
3. **Publish now** publishes each chapter in order. The first one publishes the story.

All chapters are free; set pricing in stck afterwards.

**Resume.** Progress is saved in `localStorage` per site and book. Load the same file again to continue where it stopped.

**Limits.**

- **Daily limits:** reactor caps stories and chapters created per site per rolling 24 hours. Drafts and trashed posts count.
  - The repo defaults are 100 stories and 500 chapters a day.
  - Production is lower. Chapter creation was rejected well before 500.
- **Errors look like network failures.** The API adds CORS headers only to successful responses, so the browser gets no status and no message.

## Files

| | |
| --- | --- |
| [src/load.js](src/load.js) | Opens the book, renders the PDF cover |
| [src/pdf/extract.js](src/pdf/extract.js) | PDF text, headings, outline |
| [src/epub/extract.js](src/epub/extract.js) | EPUB text, headings, TOC, cover |
| [src/chapters.js](src/chapters.js) | Defaults, split, merge, numbering |
| [src/blocks.js](src/blocks.js) | Editor block JSON (`pushId.js` from tiptap-editor) |
| [src/api.js](src/api.js), [src/auth.js](src/auth.js) | Reactor calls, session, bookmarklet |
| [src/publish.js](src/publish.js) | Create/publish sequence, resume journal |
| [src/components/](src/components/) | Sign-in, chapter list, preview, publish panel |
