<script setup lang="ts">
import { createError } from '#imports';

throw createError({ status: 404, statusText: 'Nuxt 5 page not found error' });
</script>

<template>
  <p>This page responds with a 404 error while it renders.</p>
</template>
