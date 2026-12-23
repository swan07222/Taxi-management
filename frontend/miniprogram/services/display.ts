export type ThemePreference = 'auto' | 'light' | 'dark'
// Night runs from 19:00 to 06:00 on the phone's clock. Everyone follows it unless they chose a side.
export function driverTheme(preference: unknown, hour = new Date().getHours()): 'light' | 'dark' {
  return preference === 'dark' || (preference === 'auto' && (hour >= 19 || hour < 6)) ? 'dark' : 'light'
}
const themeKey = 'driver-theme'
export function themePreference(stored: unknown = wx.getStorageSync(themeKey)): ThemePreference {
  return stored === 'light' || stored === 'dark' ? stored : 'auto'
}
export function isDark(hour?: number) {
  return driverTheme(themePreference(), hour) === 'dark'
}
export function saveThemePreference(preference: ThemePreference) {
  wx.setStorageSync(themeKey, preference)
  announceTheme()
}
// The day palette is the default in app.wxss. Only the night overrides are listed here, so every page
// (and every state of every page) can switch by changing one style string on the page.
export const nightTokens: Record<string, string> = {
  '--brand': '#ffd23f',
  '--brand-strong': '#ffd23f',
  '--brand-tint': '#3a3213',
  '--action-down': '#e6b800',
  '--danger-fill': '#e5594f',
  '--on-danger': '#16160f',
  '--on-brand': '#16160f',
  '--pickup': '#ff917d',
  '--on-pickup': '#16160f',
  '--destination': '#9ccaff',
  '--secondary': '#c5d7fa',
  '--info': '#97c9ff',
  '--success': '#7adcad',
  '--success-tint': '#16342a',
  '--danger': '#ff9994',
  '--danger-tint': '#3b1f21',
  '--warn': '#ffd093',
  '--ink': '#f5f5f2',
  '--ink-2': '#c9c9c4',
  '--ink-3': '#a1a19b',
  '--line': '#2a2a2e',
  '--border': '#44444a',
  '--surface': '#1a1a1d',
  '--raised': '#232326',
  '--canvas': '#0c0c0e',
  '--scrim': 'rgba(0,0,0,.7)',
  '--pressed': '#2a2a2e',
  '--disabled': '#2e2e32',
  '--disabled-ink': '#c9c9c4',
  '--shadow': '0 0 0 1px #2a2a2e',
  '--shadow-up': '0 -1px 0 #2a2a2e',
  '--knob': '#0c0c0e',
  '--sky': '.22',
}
export function themeVars(dark: boolean) {
  return dark
    ? Object.entries(nightTokens)
        .map(([k, v]) => k + ':' + v)
        .join(';')
    : ''
}
// Pages and icons that must repaint when the theme changes while they are open.
const listeners = new Set<() => void>()
export function onTheme(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
function announceTheme() {
  for (const listener of [...listeners]) listener()
}

// Larger WeChat text settings should expand content without changing button hit areas.
export function typeScale() {
  const preferred = wx.getAppBaseInfo?.().fontSizeSetting || 16
  const scale = Math.min(1.25, Math.max(1, preferred / 16))
  return Object.entries({ s: 14, m: 16, l: 18, xl: 22, xxl: 28 })
    .map(([k, size]) => '--fs-' + k + ':' + Math.round(size * scale) + 'px')
    .join(';')
}

// Text size and the day or night palette, as one style string for <page-meta>.
export function pageStyle(dark = isDark()) {
  return [typeScale(), themeVars(dark)].filter(Boolean).join(';')
}
// Keep the native status bar and overscroll area in sync with the day and night headers.
// WeChat's map stays light at night: `overLight` keeps the clock and menu button dark above it.
export function paintChrome(dark: boolean, overLight = false) {
  const backgroundColor = dark ? '#1a1a1d' : '#ffffff'
  wx.setNavigationBarColor?.({ frontColor: dark && !overLight ? '#ffffff' : '#000000', backgroundColor })
  wx.setBackgroundColor?.({
    backgroundColor: dark ? '#0c0c0e' : '#f4f6f9',
    backgroundColorTop: backgroundColor,
  })
}
// Opens a page, or replaces the current one once WeChat's limit of ten open pages is reached.
export function openPage(url: string) {
  wx.navigateTo({
    url,
    fail: ({ errMsg }) => {
      if (/limit/i.test(errMsg)) wx.redirectTo({ url })
    },
  })
}
// Call from onShow (and from a minute timer on pages that stay open at dusk).
type Themed = {
  data: { dark?: boolean; font?: string }
  setData(data: { dark: boolean; font: string }): void
}
export function syncTheme(page: Themed) {
  const dark = isDark()
  const font = pageStyle(dark)
  if (page.data.dark !== dark || page.data.font !== font) page.setData({ dark, font })
  paintChrome(dark)
  announceTheme()
  return dark
}
