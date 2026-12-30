<script lang="ts">
  import { browser } from '$app/environment';

  if (!browser) {
    throw new Error('Server Render Error');
  }
</script>

<h1>Server render error</h1>
