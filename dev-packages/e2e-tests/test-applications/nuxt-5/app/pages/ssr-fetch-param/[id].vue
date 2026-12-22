<script setup lang="ts">
import { useFetch, useRoute } from '#imports';

// On Bun, the text response of an internal `fetch` has no `content-type`, so `$fetch` needs the `responseType`.
const { data } = await useFetch(`/api/user/${useRoute().params.id}`, { responseType: 'text' });
</script>

<template>
  <p>{{ data }}</p>
</template>
