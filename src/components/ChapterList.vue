<script setup>
import { computed } from 'vue';
import { mergeIntoPrevious, split, splitKind } from '../chapters.js';

const props = defineProps({
  book: Object,
  entries: Array,
  chapters: Array, // computeChapters(book, entries)
  numbers: Map, // entry id -> "3" | "3.1"
  titles: Map, // entry id -> the name it is posted under
  previewId: Number,
});
const emit = defineEmits(['update:entries', 'preview']);

const includedCount = computed(() => props.chapters.filter((c) => c.entry.include).length);
const update = (next) => emit('update:entries', next);
const setAll = (include) => props.entries.forEach((e) => (e.include = include));

// chapters split from one chapter (its TOC sections, or parts) -> group id -> chapters
const groups = computed(() => {
  const byGroup = new Map();
  for (const c of props.chapters) byGroup.set(c.entry.group, [...(byGroup.get(c.entry.group) || []), c]);
  return byGroup;
});
const groupOf = (chapter) => groups.value.get(chapter.entry.group);
const inGroup = (chapter) => groupOf(chapter).length > 1;
const startsGroup = (chapter) => inGroup(chapter) && groupOf(chapter)[0] === chapter;
const groupIncluded = (chapter) => groupOf(chapter).filter((c) => c.entry.include).length;
const groupWords = (chapter) => groupOf(chapter).reduce((n, c) => n + c.words, 0);
const setGroup = (chapter, include) => groupOf(chapter).forEach((c) => (c.entry.include = include));

function splitLabel(chapter) {
  const kind = splitKind(chapter, props.entries);
  if (!kind) return null;
  return kind.kind === 'sections'
    ? { text: `Split into ${kind.count}`, hint: 'Split into its sections from the table of contents' }
    : { text: 'Split', hint: 'Split in two near the middle (Preview → "Split here" to choose the place)' };
}

function pages(chapter) {
  if (props.book.kind !== 'pdf' || chapter.firstPage == null) return '';
  const first = chapter.firstPage + 1;
  const last = chapter.lastPage + 1;
  return first === last ? `p. ${first}` : `pp. ${first}–${last}`;
}
</script>

<template>
  <section class="card chapters">
    <div class="list-head">
      <h2>Chapters <span class="muted">{{ includedCount }} of {{ chapters.length }} selected</span></h2>
      <div class="row-actions">
        <button class="link" @click="setAll(true)">All</button>
        <button class="link" @click="setAll(false)">None</button>
      </div>
    </div>

    <ol class="chapter-rows">
      <template v-for="(chapter, i) in chapters" :key="chapter.entry.id">
        <li v-if="startsGroup(chapter)" class="group-head" :class="{ off: !groupIncluded(chapter) }">
          <input
            type="checkbox"
            title="Include every chapter under this one"
            :checked="groupIncluded(chapter) === groupOf(chapter).length"
            :indeterminate="groupIncluded(chapter) > 0 && groupIncluded(chapter) < groupOf(chapter).length"
            @change="setGroup(chapter, $event.target.checked)"
          />
          <span class="group-title">{{ chapter.entry.title || 'No title' }}</span>
          <span class="meta">
            {{ groupIncluded(chapter) }} of {{ groupOf(chapter).length }} selected · {{ groupWords(chapter).toLocaleString() }} words
          </span>
        </li>
        <li
          :class="{ off: !chapter.entry.include, selected: chapter.entry.id === previewId, part: inGroup(chapter) }"
        >
          <input v-model="chapter.entry.include" type="checkbox" title="Include this chapter" />
          <span class="title-cell">
            <input v-model="chapter.entry.title" class="title" type="text" placeholder="No title" />
            <span class="posted-as">
              <template v-if="titles.get(chapter.entry.id)">Posted as <strong>{{ titles.get(chapter.entry.id) }}</strong></template>
              <template v-else>Not posted</template>
            </span>
          </span>
          <span class="meta" :class="{ empty: chapter.entry.include && !chapter.words }">
            <template v-if="pages(chapter)">{{ pages(chapter) }} · </template>
            {{ chapter.words ? `${chapter.words.toLocaleString()} words` : 'empty' }}
          </span>
          <span class="actions">
            <button :class="{ active: chapter.entry.id === previewId }" @click="emit('preview', chapter.entry.id)">
              Preview
            </button>
            <button
              :disabled="!splitLabel(chapter)"
              :title="splitLabel(chapter)?.hint || 'Too short to split'"
              @click="update(split(book, entries, chapter.entry.id))"
            >
              {{ splitLabel(chapter)?.text || 'Split' }}
            </button>
            <button :disabled="i === 0" title="Join with the chapter above" @click="update(mergeIntoPrevious(entries, chapter.entry.id))">
              Merge ↑
            </button>
          </span>
        </li>
      </template>
    </ol>
  </section>
</template>
