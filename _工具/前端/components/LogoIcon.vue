<template>
  <svg
    class="brand-logo"
    :width="size"
    :height="size"
    viewBox="0 0 64 64"
    aria-hidden="true"
  >
    <rect x="2" y="2" width="60" height="60" rx="16" fill="#2563eb" />
    <path d="M12 28L32 18L52 28L32 38Z" fill="none" stroke="#ffffff" stroke-width="4" stroke-linejoin="round" />
    <path d="M21 32.5V40.5C21 44.3 25.9 47 32 47C38.1 47 43 44.3 43 40.5V32.5" fill="none" stroke="#ffffff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M52 28V40" fill="none" stroke="#ffffff" stroke-width="4" stroke-linecap="round" />
  </svg>
</template>

<script setup>
defineProps({
  size: { type: [Number, String], default: 24 },
});
</script>
