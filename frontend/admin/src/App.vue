<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  SearchIcon,
  ChatBubbleIcon,
  ControlPlatformIcon,
  DashboardIcon,
  ErrorTriangleIcon,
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
import { sections, type Section } from './lib/columns'
import { username, can, mustChangePassword } from './lib/api'
import PasswordDialog from './components/PasswordDialog.vue'
import AskDialog from './components/AskDialog.vue'
import Brand from './components/Brand.vue'
import {
  quickFind,
  keepSession,
  subscribeSos,
  connected,
  busy,
  counts,
  countFailed,
  refreshPending,
  signOut,
  sos,
} from './lib/session'
import { currentPreference, setPreference, type Preference } from './lib/theme'
const themeChoices: [Preference, string][] = [
  ['auto', '自动'],
  ['light', '日间'],
  ['dark', '夜间'],
]
const preference = ref<Preference>(currentPreference())
function choose(value: Preference) {
  preference.value = value
  setPreference(value)
}
// Sections kept for staff who need them by address but left out of the menu to keep the console simple.
const hidden = new Set<string>(['feedback', 'system'])
const menus = computed(
  () => Object.entries(sections).filter(([key]) => can(key) && !hidden.has(key)) as [Section, string][],
)
const directory = ref<HTMLDialogElement>()
const profile = ref<HTMLDialogElement>()
const search = ref(''),
  category = ref('')
const groups = [
  ['运营', 'dashboard', 'dispatch'],
  ['人员管理', 'applications', 'drivers', 'passengers'],
  ['订单与客服', 'orders', 'tickets', 'alerts', 'feedback'],
  ['平台配置', 'rules', 'areas', 'announcements', 'settings'],
  ['系统管理', 'staff', 'system', 'logs'],
]
// The first visible link of each group carries the group's heading in the side rail.
const railLabels = computed(
  () =>
    new Map(
      groups
        .map(([label, ...keys]) => [menus.value.find(([key]) => keys.includes(key))?.[0], label] as const)
        .filter(([key]) => key),
    ),
)
const visibleGroups = computed(() =>
  groups
    .map(([label, ...keys]) => ({
      label,
      links: menus.value.filter(([key, title]) => keys.includes(key) && title.includes(search.value)),
    }))
    .filter((g) => g.links.length),
)
const targets = computed(() =>
  Object.entries({
    orders: '订单编号',
    drivers: '姓名、车牌或电话',
    passengers: '乘客手机号',
    tickets: '工单编号',
  }).filter(([key]) => can(key)),
)
function openDirectory() {
  category.value = ''
  search.value = ''
  directory.value?.showModal()
}
function lookup() {
  if (category.value && search.value) {
    quickFind(category.value, search.value)
    directory.value?.close()
  }
}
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
function changePassword() {
  profile.value?.close()
  password.value?.open(false)
}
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
watch(
  () => shell.value && can('alerts') && !mustChangePassword.value,
  (enabled, _, cleanup) => {
    if (enabled) {
      const stop = subscribeSos()
      const release = keepSession()
      cleanup(() => {
        stop?.()
        release()
      })
    }
  },
  { immediate: true },
)
let badgeTimer = 0
async function poll() {
  window.clearTimeout(badgeTimer)
  if (!document.hidden || can('alerts')) await refreshPending()
  // Another poll may have started meanwhile; keep a single timer.
  window.clearTimeout(badgeTimer)
  badgeTimer = window.setTimeout(poll, can('alerts') ? 5000 : 60000)
}
watch(() => route.fullPath, poll, { immediate: true })
function foreground() {
  if (!document.hidden) void poll()
}
function menuLabel(key: Section, text: string) {
  if (key !== 'applications' && key !== 'alerts' && key !== 'announcements') return text
  if (!counts.value) return text + '，待处理数量未知'
  if (key === 'announcements' && !counts.value.posts) return text
  const value =
    key === 'applications'
      ? counts.value.pending + ' 条待审核'
      : key === 'announcements'
        ? counts.value.posts + ' 条动态待审核'
        : counts.value.alerts + ' 条待处理，其中 ' + sos.value + ' 条紧急求助'
  return text + '，' + value + (countFailed.value ? '，数据可能已过时' : '')
}
// Clicking the banner again must reset filters and paging even at the same URL.
const queueRevision = ref(0)
onMounted(() => {
  document.addEventListener('visibilitychange', foreground)
  revealCurrentPage()
  window.addEventListener('resize', revealCurrentPage)
})
onUnmounted(() => {
  window.clearTimeout(badgeTimer)
  document.removeEventListener('visibilitychange', foreground)
  window.removeEventListener('resize', revealCurrentPage)
})
</script>
<template>
  <div v-if="shell" class="layout">
    <div class="mast">
      <Brand />
      <button class="find-menu" aria-label="菜单与搜索" @click="openDirectory">
        <SearchIcon aria-hidden="true" /><span>{{
          can('orders') && can('drivers') ? '搜索菜单、订单或司机' : '菜单与搜索'
        }}</span>
      </button>
      <span class="mast-gap"></span>
      <small v-if="can('alerts')" class="live-status">{{
        connected ? '求助实时连接正常' : '求助提醒每 5 秒轮询'
      }}</small>
      <router-link
        v-if="can('alerts')"
        to="/alerts"
        class="notifications"
        :aria-label="menuLabel('alerts', '异常提醒')"
        ><NotificationIcon aria-hidden="true" /><i v-if="counts?.alerts || sos"
      /></router-link>
      <button class="logout operator" aria-label="管理员资料" @click="profile?.showModal()">
        <UserIcon aria-hidden="true" /><span>{{ username || '管理员资料' }}</span>
      </button>
      <button aria-label="退出登录" title="退出登录" :disabled="busy" class="logout" @click="signOut">
        <LogoutIcon aria-hidden="true" />
      </button>
    </div>
    <nav aria-label="后台导航">
      <Brand />
      <div class="links" ref="navigation">
        <template v-for="[key, text] in menus" :key="key">
          <div v-if="railLabels.has(key)" class="rail-label" aria-hidden="true">
            {{ railLabels.get(key) }}
          </div>
          <router-link :to="'/' + key" active-class="selected" :aria-label="menuLabel(key, text)">
            <component :is="icons[key]" aria-hidden="true" />
            {{ text
            }}<span v-if="key === 'applications' && counts?.pending" class="badge">{{ counts.pending }}</span
            ><span v-if="key === 'announcements' && counts?.posts" class="badge">{{ counts.posts }}</span
            ><span v-if="key === 'alerts' && sos" class="badge" :title="sos + ' 条紧急求助未处理'">{{
              sos
            }}</span
            ><span
              v-else-if="key === 'alerts' && counts?.alerts"
              class="badge quiet"
              :title="counts.alerts + ' 条异常待处理'"
              >{{ counts.alerts }}</span
            >
          </router-link>
        </template>
      </div>
    </nav>
    <dialog ref="profile" class="operator-profile" aria-label="管理员资料">
      <header>
        <h2>管理员资料</h2>
        <button @click="profile?.close()">关闭</button>
      </header>
      <div class="operator-id">
        <UserIcon aria-hidden="true" /><strong>{{ username }}</strong>
      </div>
      <h3>界面主题</h3>
      <div class="theme-switch" role="group" aria-label="界面主题">
        <button
          v-for="[value, label] in themeChoices"
          :key="value"
          type="button"
          :aria-pressed="preference === value"
          @click="choose(value)"
        >
          {{ label }}
        </button>
      </div>
      <h3>可用功能</h3>
      <div class="access-list">
        <span v-for="[key, label] in menus" :key="key">{{ label }}</span>
      </div>
      <footer>
        <t-button variant="outline" :disabled="busy" @click="changePassword">修改密码</t-button>
        <router-link v-if="can('staff')" to="/staff" @click="profile?.close()">账号与角色</router-link>
      </footer>
    </dialog>
    <dialog ref="directory" class="directory" @close="search = ''">
      <header>
        <h2>菜单与搜索</h2>
        <button @click="directory?.close()">关闭</button>
      </header>
      <form class="tools" @submit.prevent="lookup">
        <select aria-label="搜索范围" v-model="category" @change="search = ''">
          <option value="">查找菜单</option>
          <option v-for="[key, label] in targets" :key="key" :value="key">{{ label }}</option>
        </select>
        <input
          autofocus
          aria-label="搜索内容"
          :placeholder="targets.find(([key]) => key === category)?.[1] || '输入菜单名称'"
          v-model.trim="search"
          :maxlength="category === 'passengers' ? 11 : category === 'drivers' ? 30 : 100"
        />
        <button v-if="category" :disabled="!search" type="submit">搜索</button>
      </form>
      <template v-if="!category">
        <p v-if="!visibleGroups.length">未找到匹配菜单</p>
        <section v-for="group in visibleGroups" :key="group.label">
          <h3>{{ group.label }}</h3>
          <router-link
            v-for="[key, label] in group.links"
            :key="key"
            :to="'/' + key"
            @click="directory?.close()"
            >{{ label }}</router-link
          >
        </section>
      </template>
    </dialog>
    <main class="work">
      <p v-if="countFailed" role="alert">
        {{ counts ? '待处理数量更新失败，显示上次结果' : '暂时无法获取待处理数量' }}
        <button type="button" @click="poll">重试</button>
      </p>
      <div v-if="can('alerts') && sos" class="sos-notice" role="alert">
        <router-link
          to="/alerts?kind=sos"
          class="sos-banner"
          @click="route.fullPath === '/alerts?kind=sos' && queueRevision++"
        >
          <ErrorTriangleIcon aria-hidden="true" />{{ countFailed ? '上次记录' : '有' }}
          {{ sos }} 条紧急求助未处理，请立即查看并联系求助人 →
        </router-link>
      </div>
      <router-view :key="route.fullPath + ':' + queueRevision" />
    </main>
    <PasswordDialog ref="password" />
  </div>
  <router-view v-else />
  <AskDialog />
</template>
