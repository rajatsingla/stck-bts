<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { forgetJournal, publishStory, readJournal } from '../publish.js';
import { ApiError } from '../api.js';

const props = defineProps({
  api: Object,
  siteId: Number,
  domain: String,
  book: Object,
  fileName: String,
  chapters: Array, // what gets published: [{ title, blocks, words }]
});

const MAX_CHAPTERS = 500; // reactor's daily limit for chapters per site

const title = ref(props.book.title || props.fileName.replace(/\.(pdf|epub)$/i, ''));
const description = ref('');
const completed = ref(false);
const publishNow = ref(true);

// cover: the book's own (EPUB cover image or PDF page 1) until the user picks another
const bookCover = ref(null);
const cover = ref(null); // File | Blob | null
const coverUrl = ref('');
const coverInput = ref(null);

watch(cover, (blob) => {
  if (coverUrl.value) URL.revokeObjectURL(coverUrl.value);
  coverUrl.value = blob ? URL.createObjectURL(blob) : '';
});
onMounted(async () => {
  try {
    bookCover.value = await props.book.coverImage();
    cover.value = bookCover.value;
  } catch {
    // no cover to offer; the user can still upload one
  }
});
onBeforeUnmount(() => coverUrl.value && URL.revokeObjectURL(coverUrl.value));

function pickCover(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (file && file.type.startsWith('image/')) cover.value = file;
}

const running = ref(false);
const log = ref([]);
const error = ref('');
const result = ref(null);
const journal = ref(readJournal(props.siteId, props.book.fingerprint));

const problems = computed(() => {
  const list = [];
  if (!title.value.trim()) list.push('Give the story a title.');
  if (!props.chapters.length) list.push('Select at least one chapter.');
  if (props.chapters.length > MAX_CHAPTERS) list.push(`stck allows ${MAX_CHAPTERS} new chapters a day; select fewer.`);
  const empty = props.chapters.find((c) => !c.words);
  if (empty) list.push(`"${empty.title}" has no text. Leave it out or merge it.`);
  return list;
});

const unfinished = computed(() => {
  const j = journal.value;
  if (!j?.storyId) return null;
  const published = j.chapters.filter((c) => c.published).length;
  return { storyId: j.storyId, created: j.chapters.length, published };
});

const storyUrl = (id) => `https://${props.domain}/story/${id}`;
const editUrl = (storyId, chapterId) => `https://${props.domain}/story/${storyId}/chapter/${chapterId}/edit`;

function startOver() {
  forgetJournal(props.siteId, props.book.fingerprint);
  journal.value = null;
  result.value = null;
  log.value = [];
  error.value = '';
}

async function run() {
  running.value = true;
  error.value = '';
  result.value = null;
  log.value = [];
  try {
    result.value = await publishStory({
      api: props.api,
      siteId: props.siteId,
      fingerprint: props.book.fingerprint,
      story: { title: title.value.trim(), description: description.value, completed: completed.value, cover: cover.value },
      chapters: props.chapters,
      publishNow: publishNow.value,
      onStep: (message) => log.value.push(message),
    });
  } catch (e) {
    // the gateway hides why stck refused, so name the usual causes
    error.value =
      e instanceof ApiError && !e.status
        ? `${e.message}. Usual causes: stck's daily limit (100 stories and 500 chapters a day), an ` +
          'expired session, or a dropped connection. Press the button again to continue from where it stopped.'
        : e.message;
  } finally {
    running.value = false;
    journal.value = readJournal(props.siteId, props.book.fingerprint);
  }
}
</script>

<template>
  <section class="card publish">
    <h2>Story</h2>
    <div class="story-fields">
      <div class="cover">
        <img v-if="coverUrl" :src="coverUrl" alt="Story cover" />
        <div v-else class="no-cover muted small">No cover</div>
        <input ref="coverInput" type="file" accept="image/*" hidden @change="pickCover" />
        <div class="cover-actions">
          <button @click="coverInput.click()">{{ cover ? 'Change' : 'Upload' }}</button>
          <button v-if="cover" @click="cover = null">Remove</button>
          <button v-if="bookCover && cover !== bookCover" class="link small" @click="cover = bookCover">
            Use the book's cover
          </button>
        </div>
      </div>
      <div class="fields">
        <label>Title <input v-model="title" type="text" /></label>
        <label>
          Description <span class="muted">(optional)</span>
          <textarea v-model="description" rows="4" placeholder="What the story is about"></textarea>
        </label>
        <label class="inline">
          <input v-model="completed" type="checkbox" /> Mark the story as complete
          <span class="muted">(readers see it isn't ongoing)</span>
        </label>
        <label class="inline">
          <input v-model="publishNow" type="checkbox" /> Publish now
          <span class="muted">(otherwise everything is left as drafts to check in stck)</span>
        </label>
      </div>
    </div>

    <p v-if="unfinished && !result" class="warn">
      An earlier run for this book made <a :href="storyUrl(unfinished.storyId)" target="_blank" rel="noopener">story {{ unfinished.storyId }}</a>
      with {{ unfinished.created }} chapters ({{ unfinished.published }} published). Publishing continues it.
      <button class="link" :disabled="running" @click="startOver">Start over as a new story</button>
    </p>

    <ul v-if="problems.length" class="problems">
      <li v-for="p in problems" :key="p">{{ p }}</li>
    </ul>

    <button class="primary" :disabled="running || problems.length > 0" @click="run">
      {{ running ? 'Working…' : `${publishNow ? 'Publish' : 'Create drafts of'} the story with ${chapters.length} chapter${chapters.length === 1 ? '' : 's'}` }}
    </button>

    <ol v-if="log.length" class="log">
      <li v-for="(line, i) in log" :key="i">{{ line }}</li>
    </ol>
    <p v-if="error" class="error">{{ error }}</p>

    <div v-if="result" class="done">
      <p>
        <strong>{{ publishNow ? 'Published.' : 'Drafts created.' }}</strong>
        <a :href="storyUrl(result.storyId)" target="_blank" rel="noopener">Open the story</a>
        <template v-if="result.chapters.length">
          ·
          <a :href="editUrl(result.storyId, result.chapters[0].id)" target="_blank" rel="noopener">Edit chapter 1</a>
        </template>
      </p>
    </div>
  </section>
</template>
