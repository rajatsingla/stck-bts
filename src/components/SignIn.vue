<script setup>
import { computed, ref } from 'vue';
import { bookmarklet } from '../auth.js';
import { signIn } from '../api.js';

defineProps({ checking: Boolean, error: String });
const emit = defineEmits(['token']);

const toolUrl = window.location.origin + window.location.pathname;
const bookmarkletHref = computed(() => bookmarklet(toolUrl));

const login = ref('');
const password = ref('');
const busy = ref(false);
const formError = ref('');

async function submit() {
  busy.value = true;
  formError.value = '';
  const value = login.value.trim();
  try {
    const credentials = value.includes('@') ? { email: value } : { mobile: value };
    emit('token', await signIn({ ...credentials, password: password.value }));
  } catch {
    formError.value =
      'Sign-in failed. Check the email and password. If you sign in to stck with Google or Apple, use the bookmark below instead.';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card signin">
    <h2 class="signin-title">Book to story</h2>
    <p class="muted signin-lead">PDF or EPUB in, chapters out.</p>
    <p v-if="checking" class="muted">Checking your session…</p>
    <p v-if="error" class="error">{{ error }}</p>

    <form class="signin-form" @submit.prevent="submit">
      <input v-model="login" type="text" placeholder="Email or mobile" autocomplete="username" required />
      <input v-model="password" type="password" placeholder="Password" autocomplete="current-password" required />
      <button type="submit" :disabled="busy">{{ busy ? 'Signing in…' : 'Sign in' }}</button>
    </form>
    <p v-if="formError" class="error">{{ formError }}</p>

    <details class="option">
      <summary>Signed in to stck with Google or Apple?</summary>
      <ol>
        <li>
          Drag this to your bookmarks bar:
          <a class="bookmarklet" :href="bookmarkletHref" @click.prevent>Send to book tool</a>
        </li>
        <li>Open <a href="https://stck.me" target="_blank" rel="noopener">stck.me</a>, signed in.</li>
        <li>Click the bookmark. This tool opens in a new tab, connected.</li>
      </ol>
      <p class="muted small">
        The bookmark hands over your stck.me session in the link fragment, which is never sent to
        a server. This tab keeps it until you close it.
      </p>
    </details>
  </section>
</template>
