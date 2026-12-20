<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  ChatBubbleIcon,
  DashboardIcon,
  HistoryIcon,
  LogoutIcon,
  MapLocationIcon,
  SettingIcon,
  TaskIcon,
  UserCheckedIcon,
  UserIcon,
  VehicleIcon,
} from 'tdesign-icons-vue-next'
import { sections, type Section } from './columns'
import { can } from './api'
import Brand from './Brand.vue'
import taxi from '../../miniprogram/assets/taxi.svg'
import { busy, pending, refreshPending, signOut } from './session'
const menus = computed(() => Object.entries(sections).filter(([key]) => can(key)) as [Section, string][])
const icons = {
  dashboard: DashboardIcon,
  dispatch: MapLocationIcon,
  applications: UserCheckedIcon,
  drivers: VehicleIcon,
  passengers: UserIcon,
  orders: TaskIcon,
  feedback: ChatBubbleIcon,
  settings: SettingIcon,
  logs: HistoryIcon,
} satisfies Record<Section, unknown>

const route = useRoute()
const shell = computed(() => !route.meta.public)
const navigation = ref<HTMLElement>()
function revealCurrentPage() {
  const nav = navigation.value
  if (nav && nav.scrollWidth > nav.clientWidth) {
    const active = nav.querySelector<HTMLElement>('.selected')
    if (active) nav.scrollLeft = active.offsetLeft + (active.offsetWidth - nav.clientWidth) / 2
  }
}
watch(() => route.path, revealCurrentPage, { flush: 'post' })
let badgeTimer: number
watch(() => route.fullPath, refreshPending, { immediate: true })
onMounted(() => {
  revealCurrentPage()
  window.addEventListener('resize', revealCurrentPage)
  badgeTimer = window.setInterval(() => {
    if (!document.hidden) void refreshPending()
  }, 60000)
})
onUnmounted(() => {
  window.clearInterval(badgeTimer)
  window.removeEventListener('resize', revealCurrentPage)
})
</script>
<template>
  <div v-if="shell" class="layout">
    <div class="mast">
      <Brand />
      <span class="mast-label">运营管理后台</span>
      <img :src="taxi" class="mast-cab" alt="" />
      <button :disabled="busy" class="logout" @click="signOut">
        <LogoutIcon aria-hidden="true" />退出登录
      </button>
    </div>
    <nav ref="navigation" aria-label="后台导航">
      <router-link
        v-for="[key, text] in menus"
        :key="key"
        :to="'/' + key"
        active-class="selected"
        :aria-label="text"
      >
        <component :is="icons[key]" aria-hidden="true" />
        {{ text }}<span v-if="key === 'applications' && pending" class="badge">{{ pending }}</span>
      </router-link>
    </nav>
    <main class="work"><router-view :key="route.fullPath" /></main>
  </div>
  <router-view v-else />
</template>
