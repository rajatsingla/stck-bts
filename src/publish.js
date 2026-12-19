/**
 * Creates the story and its chapters, the way tango does:
 *
 *   1. POST  {site}/posts  { ptype: 'parent', subtype: 'story', meta }  -> story id
 *   2. POST  sites/{site}/posts/{story}/images  (cover, optional)
 *      PATCH {site}/posts/{story}  { blocks with the cover, last_version }
 *   3. POST  {site}/posts  { ptype: 'chapter', subtype: 'rich', parent } per chapter, in order
 *   4. POST  {site}/posts/{id}/publish  per chapter, in order (optional)
 *
 * Reactor has no chapter order field: chapters list by id, so they are created
 * one at a time in reading order. Publishing the first chapter publishes the story.
 *
 * Each step is written to a localStorage journal keyed by site and PDF, so a run
 * that stops (rate limit, dropped connection) continues instead of making a
 * second story. A create whose answer was lost may still have made the chapter;
 * on resume, a draft chapter of the story with the same title that the journal
 * doesn't know is adopted rather than created again.
 */
import { chapterDoc, storyDoc } from './blocks.js';

const journalKey = (siteId, fingerprint) => `pdf_chapters.journal.${siteId}.${fingerprint}`;

export function readJournal(siteId, fingerprint) {
  try {
    return JSON.parse(localStorage.getItem(journalKey(siteId, fingerprint))) || null;
  } catch {
    return null;
  }
}

export function forgetJournal(siteId, fingerprint) {
  localStorage.removeItem(journalKey(siteId, fingerprint));
}

/**
 * story:    { title, description, completed, cover: File | Blob | null }
 * chapters: [{ title, blocks }] in reading order
 * onStep:   (message) => void
 * -> { storyId, chapters: [{ title, id, published }] }
 */
export async function publishStory({ api, siteId, fingerprint, story, chapters, publishNow, onStep }) {
  const key = journalKey(siteId, fingerprint);
  const journal = readJournal(siteId, fingerprint) || { storyId: null, coverDone: false, chapters: [] };
  const save = () => localStorage.setItem(key, JSON.stringify(journal));

  // a resumed run must be publishing the same chapter list it started with
  journal.chapters.forEach((done, i) => {
    if (chapters[i]?.title !== done.title) {
      throw new Error(
        `This PDF was already partly sent to story ${journal.storyId} with a different chapter list ` +
          `(chapter ${i + 1} was "${done.title}"). Restore that list, or start over as a new story.`
      );
    }
  });

  const resuming = Boolean(journal.storyId);
  if (!journal.storyId) {
    onStep('Creating the story');
    journal.storyId = await api.createPost(siteId, {
      title: story.title,
      ptype: 'parent',
      subtype: 'story',
      blocks: storyDoc(story.description),
      // tango's "mark as complete" (useEditor.ts createOrUpdateSerial)
      ...(story.completed ? { meta: { post_completed: true } } : {}),
    });
    save();
  }
  const storyId = journal.storyId;

  if (story.cover && !journal.coverDone) {
    onStep('Uploading the cover');
    const name = story.cover.name || `cover.${(story.cover.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')}`;
    const image = await api.uploadImage(siteId, storyId, story.cover, name, 'story');
    await api.patchPost(siteId, storyId, {
      title: story.title,
      blocks: storyDoc(story.description, image),
      last_version: 0,
    });
    journal.coverDone = true;
    save();
  }

  let orphans = [];
  if (resuming && journal.chapters.length < chapters.length) {
    const known = new Set(journal.chapters.map((c) => c.id));
    orphans = ((await api.children(siteId, storyId)) || []).filter((c) => !known.has(c.id));
  }

  for (let i = journal.chapters.length; i < chapters.length; i++) {
    const chapter = chapters[i];
    const orphan = orphans.find((c) => c.title === chapter.title);
    let id;
    if (orphan) {
      orphans = orphans.filter((c) => c !== orphan);
      id = orphan.id;
      onStep(`Chapter ${i + 1}/${chapters.length}: found the draft an earlier run made`);
    } else {
      onStep(`Creating chapter ${i + 1}/${chapters.length}: ${chapter.title}`);
      id = await api.createPost(siteId, {
        title: chapter.title,
        ptype: 'chapter',
        subtype: 'rich',
        parent: storyId,
        blocks: chapterDoc(chapter.blocks),
      });
    }
    journal.chapters.push({ title: chapter.title, id, published: false });
    save();
  }

  if (publishNow) {
    for (const [i, chapter] of journal.chapters.entries()) {
      if (chapter.published) continue;
      onStep(`Publishing chapter ${i + 1}/${journal.chapters.length}`);
      await api.publishPost(siteId, chapter.id);
      chapter.published = true;
      save();
    }
  }

  onStep('Done');
  return { storyId, chapters: journal.chapters };
}
