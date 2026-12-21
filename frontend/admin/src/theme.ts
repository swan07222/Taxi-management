// Day/night theme. Only the choice (auto, light or dark) is stored; nothing sensitive.
export type Preference = 'auto' | 'light' | 'dark'
export type Theme = 'light' | 'dark'
const KEY = 'admin-theme'
const COLORS: Record<Theme, string> = { light: '#f4f6f9', dark: '#0c0c0e' }

// Auto mode follows the clock: dark from 19:00 until 06:00.
export function themeFor(preference: Preference, hour: number = new Date().getHours()): Theme {
  if (preference === 'light' || preference === 'dark') return preference
  return hour >= 19 || hour < 6 ? 'dark' : 'light'
}

export function readPreference(): Preference {
  try {
    const stored = window.localStorage.getItem(KEY)
    return stored === 'light' || stored === 'dark' ? stored : 'auto'
  } catch {
    return 'auto'
  }
}

export function applyTheme(preference: Preference = readPreference()): Theme {
  const theme = themeFor(preference)
  const root = document.documentElement
  root.dataset.theme = theme
  // TDesign's own dark tokens follow this attribute.
  if (theme === 'dark') root.setAttribute('theme-mode', 'dark')
  else root.removeAttribute('theme-mode')
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.append(meta)
  }
  meta.content = COLORS[theme]
  return theme
}

const listeners = new Set<(preference: Preference, theme: Theme) => void>()
export function onThemeChange(listener: (preference: Preference, theme: Theme) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function setPreference(preference: Preference) {
  try {
    if (preference === 'auto') window.localStorage.removeItem(KEY)
    else window.localStorage.setItem(KEY, preference)
  } catch {
    // Storage may be blocked; the choice then lasts until the page closes.
  }
  current = preference
  const theme = applyTheme(preference)
  listeners.forEach((listener) => listener(preference, theme))
}

let current: Preference | undefined
export function currentPreference(): Preference {
  return (current ??= readPreference())
}

// Apply once, then re-check every minute while the preference is automatic.
export function startTheme() {
  applyTheme(currentPreference())
  const timer = window.setInterval(() => {
    if (currentPreference() !== 'auto') return
    const before = document.documentElement.dataset.theme
    const theme = applyTheme('auto')
    if (theme !== before) listeners.forEach((listener) => listener('auto', theme))
  }, 60000)
  return () => window.clearInterval(timer)
}
