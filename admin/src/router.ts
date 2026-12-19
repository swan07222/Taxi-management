import { createRouter, createWebHashHistory } from 'vue-router'
import { loggedIn } from './api'

// Hash history: the console is served as static files from CloudBase hosting with no rewrite rules.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', redirect: '/dashboard' },
    { path: '/dashboard', component: () => import('./views/DashboardView.vue') },
    { path: '/applications', component: () => import('./views/ApplicationsView.vue') },
    { path: '/drivers', component: () => import('./views/DriversView.vue') },
    { path: '/orders', component: () => import('./views/OrdersView.vue') },
    {
      path: '/passengers',
      component: () => import('./views/RecordsView.vue'),
      props: { area: 'passengers' },
    },
    { path: '/feedback', component: () => import('./views/RecordsView.vue'), props: { area: 'feedback' } },
    { path: '/logs', component: () => import('./views/RecordsView.vue'), props: { area: 'logs' } },
    { path: '/settings', component: () => import('./views/SettingsView.vue') },
    { path: '/:rest(.*)', redirect: '/dashboard' },
  ],
})
// Keep the review badge fresh as staff move around; also every minute while the console is open.
router.afterEach(() => void import('./session').then((s) => s.refreshPending()))
setInterval(() => void import('./session').then((s) => s.refreshPending()), 60000)
router.beforeEach((to) => {
  if (!to.meta.public && !loggedIn()) return '/login'
  if (to.path === '/login' && loggedIn()) return '/dashboard'
})
