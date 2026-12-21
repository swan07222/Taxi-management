<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { holidayAt, untilBeijingMidnight } from '../../../../shared/domain/holidays'

defineProps<{ variant: 'login' | 'dashboard' }>()
const scene = ref(holidayAt(Date.now()))
let timer: number | undefined
function refresh() {
  window.clearTimeout(timer)
  if (document.hidden) return
  const now = Date.now()
  const current = holidayAt(now)
  if (current?.id !== scene.value?.id) scene.value = current
  timer = window.setTimeout(refresh, untilBeijingMidnight(now))
}
onMounted(() => {
  refresh()
  document.addEventListener('visibilitychange', refresh)
})
onUnmounted(() => {
  window.clearTimeout(timer)
  document.removeEventListener('visibilitychange', refresh)
})
</script>
<template>
  <span v-if="scene" :key="scene.id" class="festival" :class="'festival-' + variant">
    <span class="wish">{{ scene.greeting }}</span>
    <img :src="'./holidays/' + scene.id + '.jpg'" alt="" @error="scene = null" />
  </span>
  <slot v-else />
</template>
<style scoped>
.festival {
  display: flex;
  align-items: center;
  gap: 16px;
  pointer-events: none;
}
.wish {
  font-weight: 600;
  font-size: 16px;
  letter-spacing: 0.04em;
}
img {
  object-fit: cover;
}
.festival-login {
  position: absolute;
  inset: 30% 0 8px;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-end;
  gap: 32px;
}
.festival-login .wish {
  padding-inline: 10%;
  font-size: 19px;
}
.festival-login img {
  width: 100%;
  aspect-ratio: 2.4;
}
.festival-dashboard {
  position: absolute;
  right: 12px;
  top: 0;
}
.festival-dashboard img {
  width: 136px;
  height: 56px;
  border-radius: 8px;
}
@container (max-width: 630px) {
  .festival-dashboard .wish {
    display: none;
  }
}
@media (max-width: 700px) {
  .festival-login {
    inset: auto 0 8px;
    height: 86px;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }
  .festival-login .wish {
    padding: 0 8px 0 24px;
    font-size: 15px;
    text-wrap: balance;
  }
  .festival-login img {
    width: 52%;
    height: 100%;
    border-radius: 10px 0 0;
  }
}
@container (max-width: 430px) {
  .festival-dashboard {
    position: static;
  }
  .festival-dashboard img {
    width: 72px;
    height: 30px;
  }
}
@container (max-width: 195px) {
  .festival-dashboard {
    display: none;
  }
}
</style>
