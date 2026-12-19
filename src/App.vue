<script setup>
import { computed, onMounted, ref, shallowRef } from 'vue';
import { createClient } from './api.js';
import { forgetToken, loadToken, saveToken, takeTokenFromUrl } from './auth.js';
import { ACCEPT, bookKind, openBook } from './load.js';
import { chapterNumbers, computeChapters, initialEntries, publishedTitles } from './chapters.js';
import SignIn from './components/SignIn.vue';
import ChapterList from './components/ChapterList.vue';
import ChapterPreview from './components/ChapterPreview.vue';
import PublishPanel from './components/PublishPanel.vue';

// ----- account -----
const token = ref(null);
const user = ref(null); // users/me: { id, name, site_id, ... }
const domain = ref(''); // the creator's stck host, for links
const authError = ref('');
const checking = ref(false);
const api = computed(() => (token.value ? createClient(token.value) : null));

async function connect(newToken) {
  checking.value = true;
  authError.value = '';
  try {
    const client = createClient(newToken);
    const me = await client.user();
    if (!me?.site_id) {
      authError.value = "This account has no stck page yet, so it can't publish. Create your page on stck.me first.";
      return;
    }
    const account = await client.account().catch(() => null);
    const host = account?.domain || '';
    domain.value = !host ? '' : host.includes('.') ? host : `${host}.stck.me`;
    user.value = me;
    token.value = newToken;
    saveToken(newToken);
  } catch {
    forgetToken();
    authError.value = "stck didn't accept that session. It may have expired: sign in again.";
  } finally {
    checking.value = false;
  }
}

function signOut() {
  forgetToken(); // local only: reactor's signout would end the user's stck.me session too
  token.value = null;
  user.value = null;
  clearFile();
}

onMounted(() => {
  const handed = takeTokenFromUrl() || loadToken();
  if (handed) connect(handed);
});

// ----- book -----
const book = shallowRef(null);
const fileName = ref('');
const reading = ref(null); // { done, total } while reading
const readError = ref('');
const dragging = ref(false);

const entries = ref([]);
const source = ref('');
const previewId = ref(null);

const chapters = computed(() => (book.value ? computeChapters(book.value, entries.value) : []));
const numbers = computed(() => chapterNumbers(chapters.value));
const titles = computed(() => publishedTitles(chapters.value, numbers.value));
const previewed = computed(() => chapters.value.find((c) => c.entry.id === previewId.value) || null);
// what gets published: included chapters with their final names
const toPublish = computed(() =>
  chapters.value
    .filter((c) => c.entry.include)
    .map((c) => ({ title: titles.value.get(c.entry.id), blocks: c.blocks, words: c.words }))
);
const lowText = computed(() => {
  if (book.value?.kind !== 'pdf') return false;
  const words = book.value.blocks.reduce((n, b) => n + b.text.split(/\s+/).length, 0);
  return words < book.value.pageCount * 20;
});
const sourceLabel = computed(() => {
  if (source.value === 'outline') return 'its table of contents';
  if (source.value === 'headings') return 'its large headings (no table of contents found)';
  return book.value?.kind === 'epub' ? 'its files (no table of contents found)' : 'every 10 pages (no table of contents or headings found)';
});

function clearFile() {
  book.value?.destroy();
  book.value = null;
  entries.value = [];
  previewId.value = null;
  readError.value = '';
}

async function loadFile(file) {
  if (!file) return;
  if (!bookKind(file)) {
    readError.value = 'Choose a PDF or EPUB file.';
    return;
  }
  clearFile();
  reading.value = { done: 0, total: 0 };
  try {
    const opened = await openBook(file, (done, total) => (reading.value = { done, total }));
    const start = initialEntries(opened);
    book.value = opened;
    fileName.value = file.name;
    entries.value = start.entries;
    source.value = start.source;
  } catch (error) {
    readError.value =
      error?.name === 'PasswordException'
        ? 'This PDF is password protected. Remove the password and try again.'
        : `Could not read this file: ${error?.message || error}`;
  } finally {
    reading.value = null;
  }
}

function onDrop(event) {
  dragging.value = false;
  loadFile(event.dataTransfer?.files?.[0]);
}
</script>

<template>
  <header class="top">
    <h1>STCK.me</h1>
    <div v-if="user" class="who">
      <span>{{ user.name }}<template v-if="domain"> · <a :href="`https://${domain}`" target="_blank" rel="noopener">{{ domain }}</a></template></span>
      <button class="link" @click="signOut">Sign out</button>
    </div>
  </header>

  <main>
    <SignIn v-if="!user" :checking="checking" :error="authError" @token="connect" />

    <template v-else-if="!book">
      <label
        class="card drop"
        :class="{ dragging }"
        @dragover.prevent="dragging = true"
        @dragleave="dragging = false"
        @drop.prevent="onDrop"
      >
        <input type="file" :accept="ACCEPT" hidden @change="loadFile($event.target.files[0])" />
        <template v-if="reading">
          <strong>Reading the book…</strong>
          <span v-if="reading.total">{{ reading.done }} of {{ reading.total }}</span>
        </template>
        <template v-else>
          <strong>Drop a PDF or EPUB here, or click to choose one</strong>
          <span>Chapters come from its table of contents. Nothing is sent to stck until you publish.</span>
        </template>
      </label>
      <p v-if="readError" class="error">{{ readError }}</p>
    </template>

    <template v-else>
      <div class="file-bar">
        <span><strong>{{ fileName }}</strong> · chapters from {{ sourceLabel }}</span>
        <button class="link" @click="clearFile">Choose another book</button>
      </div>
      <p v-if="lowText" class="warn">
        This PDF has very little text. It may be scanned images, which this tool can't read (no OCR).
      </p>

      <div class="workspace" :class="{ previewing: previewed }">
        <ChapterList
          v-model:entries="entries"
          :book="book"
          :chapters="chapters"
          :numbers="numbers"
          :titles="titles"
          :preview-id="previewId"
          @preview="previewId = previewId === $event ? null : $event"
        />
        <ChapterPreview
          v-if="previewed"
          v-model:entries="entries"
          :chapter="previewed"
          :title="titles.get(previewed.entry.id)"
          @close="previewId = null"
        />
      </div>

      <PublishPanel
        :key="book.fingerprint"
        :api="api"
        :site-id="user.site_id"
        :domain="domain"
        :book="book"
        :file-name="fileName"
        :chapters="toPublish"
      />
    </template>
  </main>
</template>
