<script setup lang="ts">
import type { ReadState } from '../lib/read'
defineProps<{ state: ReadState; label: string }>()
defineEmits<{ retry: [] }>()
</script>
<template>
  <p v-if="state === 'loading'" role="status">正在加载{{ label }}…</p>
  <p v-else-if="state !== 'ready'" role="alert">
    {{ state === 'forbidden' ? '当前账号无权查看' + label : label + '加载失败' }}
    <button type="button" @click="$emit('retry')">重试</button>
  </p>
</template>
<style scoped>
button {
  min-height: 44px;
  padding: 0 12px;
  text-decoration: underline;
}
</style>
