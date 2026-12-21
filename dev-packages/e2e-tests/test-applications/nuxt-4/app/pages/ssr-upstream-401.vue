<script setup lang="ts">
// Not `createError`: a failed upstream request throws a plain error with a status.
throw Object.assign(new Error('Nuxt 4 upstream 401'), { statusCode: 401 });
</script>

<template>
  <p>This page fails while it renders.</p>
</template>
