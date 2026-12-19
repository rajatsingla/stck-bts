<script setup>
import { computed, h, ref, watch } from 'vue';
import { isSceneBreak, splitAt } from '../chapters.js';

const props = defineProps({
  chapter: Object,
  title: String, // the name it is posted under, if included
  entries: Array,
});
const emit = defineEmits(['update:entries', 'close']);

const PAGE = 150;
const limit = ref(PAGE);
watch(() => props.chapter.entry.id, () => (limit.value = PAGE));
const hidden = computed(() => Math.max(0, props.chapter.blocks.length - limit.value));

// blocks to show, with the number an ordered-list item will get (each list starts at 1)
const items = computed(() => {
  let number = 0;
  let list = null;
  return props.chapter.blocks.slice(0, limit.value).map((block) => {
    if (block.kind === 'li' && block.list === 'ordered') {
      number = block.listId === list ? number + 1 : 1;
      list = block.listId;
    } else {
      list = null;
    }
    return { block, number, sceneBreak: isSceneBreak(block) };
  });
});

/** Styled runs as they will look: <strong>, <em>, <br>. */
const Runs = (p) =>
  (p.runs ?? [{ text: p.text }]).flatMap((run) =>
    run.text.split('\n').flatMap((part, i) => {
      let node = part;
      if (run.italic) node = h('em', node);
      if (run.bold) node = h('strong', [node]);
      return i ? [h('br'), node] : [node];
    })
  );
Runs.props = ['runs', 'text'];

const splitHere = (block) => emit('update:entries', splitAt(props.entries, props.chapter.entry.id, block.key));
</script>

<template>
  <section class="card preview">
    <div class="preview-head">
      <p class="muted small">Preview · as it will be posted · hover a paragraph to split there</p>
      <button class="link" @click="emit('close')">Close</button>
    </div>
    <h2>{{ title || chapter.entry.title || 'Untitled' }}</h2>
    <p v-if="!items.length" class="muted">No text in this chapter.</p>
    <div v-for="(item, i) in items" :key="item.block.key" class="preview-block" :class="{ first: i === 0 }">
      <button v-if="i > 0" class="split-here" title="Start a new part of this chapter here" @click="splitHere(item.block)">
        ✂ Split here
      </button>
      <h3 v-if="item.block.kind === 'h' && item.block.level === 3">{{ item.block.text }}</h3>
      <h5 v-else-if="item.block.kind === 'h'">{{ item.block.text }}</h5>
      <hr v-else-if="item.sceneBreak" />
      <p v-else-if="item.block.kind === 'li'" class="list-item">
        <span class="marker">{{ item.block.list === 'ordered' ? `${item.number}.` : '•' }}</span>
        <span><Runs :runs="item.block.runs" :text="item.block.text" /></span>
      </p>
      <blockquote v-else-if="item.block.kind === 'quote'"><Runs :runs="item.block.runs" :text="item.block.text" /></blockquote>
      <p v-else><Runs :runs="item.block.runs" :text="item.block.text" /></p>
    </div>
    <button v-if="hidden" class="link" @click="limit += PAGE">Show more ({{ hidden }} paragraphs left)</button>
  </section>
</template>
