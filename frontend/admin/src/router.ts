import { createRouter, createWebHashHistory } from 'vue-router'
import { loggedIn, can } from './lib/api'
import { settle } from './lib/confirm'

// Hash history: the console is served as static files from CloudBase hosting with no rewrite rules.
export const router = createRouter({
  history: createWebHashHistory(),
  scrollBehavior: () => ({ top: 0 }),
  routes: [
    { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', redirect: '/dashboard' },
    { path: '/dashboard', component: () => import('./views/DashboardView.vue') },
    { path: '/dispatch', component: () => import('./views/DispatchView.vue') },
    { path: '/applications', component: () => import('./views/ApplicationsView.vue') },
    { path: '/drivers', component: () => import('./views/DriversView.vue') },
    { path: '/orders', component: () => import('./views/OrdersView.vue') },
    { path: '/passengers', component: () => import('./views/PassengersView.vue') },
    { path: '/tickets', component: () => import('./views/TicketsView.vue') },
    { path: '/alerts', component: () => import('./views/AlertsView.vue') },
    { path: '/rules', component: () => import('./views/RulesView.vue') },
    { path: '/areas', component: () => import('./views/AreasView.vue') },
    { path: '/announcements', component: () => import('./views/AnnouncementsView.vue') },
    { path: '/staff', component: () => import('./views/StaffView.vue') },
    { path: '/system', component: () => import('./views/SystemView.vue') },
    { path: '/feedback', component: () => import('./views/RecordsView.vue'), props: { area: 'feedback' } },
    { path: '/logs', component: () => import('./views/RecordsView.vue'), props: { area: 'logs' } },
    { path: '/settings', component: () => import('./views/SettingsView.vue') },
    { path: '/:rest(.*)', redirect: '/dashboard' },
  ],
})
// The overview, or the first section the role may open when it does not include the overview.
function home() {
  if (can('dashboard')) return '/dashboard'
  const open = router.getRoutes().find((r) => can(r.path.slice(1)))
  return open?.path || '/dashboard'
}
router.beforeEach((to) => {
  if (!to.meta.public && !loggedIn()) return '/login'
  if (!to.meta.public && to.path !== home() && !can(to.path.slice(1))) return home()
  if (to.path === '/login' && loggedIn()) return home()
})
// A confirmation left open by one page must not follow the operator to the next.
router.afterEach(() => settle(undefined))
