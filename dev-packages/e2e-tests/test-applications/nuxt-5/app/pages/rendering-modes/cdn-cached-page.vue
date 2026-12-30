<script setup lang="ts">
import { useResponseHeader } from '#imports';

useResponseHeader('cdn-cache-control').value = 'max-age=60';
</script>

<template><p>CDN Cached Page</p></template>
