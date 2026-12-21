<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  ChatBubbleIcon,
  ControlPlatformIcon,
  DashboardIcon,
  ErrorTriangleIcon,
  LockOnIcon,
  MapInformationIcon,
  NotificationIcon,
  ServiceIcon,
  SystemSettingIcon,
  UsergroupIcon,
  HistoryIcon,
  LogoutIcon,
  MapLocationIcon,
  SettingIcon,
  TaskIcon,
  UserCheckedIcon,
  UserIcon,
  VehicleIcon,
} from 'tdesign-icons-vue-next'
import { groupStarts, sections, type Section } from './columns'
import { can, mustChangePassword } from './api'
import PasswordDialog from './views/PasswordDialog.vue'
import Brand from './Brand.vue'
import { busy, pending, refreshPending, signOut } from './session'
const menus = computed(() => Object.entries(sections).filter(([key]) => can(key)) as [Section, string][])
const icons = {
  dashboard: DashboardIcon,
  dispatch: MapLocationIcon,
  applications: UserCheckedIcon,
  drivers: VehicleIcon,
  passengers: UserIcon,
  orders: TaskIcon,
  tickets: ServiceIcon,
  alerts: ErrorTriangleIcon,
  feedback: ChatBubbleIcon,
  rules: ControlPlatformIcon,
  areas: MapInformationIcon,
  announcements: NotificationIcon,
  settings: SettingIcon,
  staff: UsergroupIcon,
  system: SystemSettingIcon,
  logs: HistoryIcon,
} satisfies Record<Section, unknown>
const password = ref<InstanceType<typeof PasswordDialog>>()
// After a reset the account must pick its own password before using the console.
watch(
  () => mustChangePassword.value && shell.value,
  (needed) => needed && password.value?.open(true),
  { flush: 'post' },
)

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
      <span class="mast-gap"></span>
      <button :disabled="busy" class="logout" @click="password?.open(false)">
        <LockOnIcon aria-hidden="true" />修改密码
      </button>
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
        :class="{ group: groupStarts.has(key) }"
        :aria-label="text"
      >
        <component :is="icons[key]" aria-hidden="true" />
        {{ text }}<span v-if="key === 'applications' && pending" class="badge">{{ pending }}</span>
      </router-link>
    </nav>
    <main class="work"><router-view :key="route.fullPath" /></main>
    <PasswordDialog ref="password" />
  </div>
  <router-view v-else />
</template>
