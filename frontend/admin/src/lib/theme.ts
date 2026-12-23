// Day/night theme. Only the choice (auto, light or dark) is stored; nothing sensitive.
export type Preference = 'auto' | 'light' | 'dark'
export type Theme = 'light' | 'dark'
const KEY = 'admin-theme'
const COLORS: Record<Theme, string> = { light: '#f4f6f9', dark: '#0c0c0e' }

// Auto mode follows the clock: dark from 19:00 until 06:00.
function themeFor(preference: Preference, hour: number = new Date().getHours()): Theme {
  if (preference === 'light' || preference === 'dark') return preference
  return hour >= 19 || hour < 6 ? 'dark' : 'light'
}

function readPreference(): Preference {
  try {
    const stored = window.localStorage.getItem(KEY)
    return stored === 'light' || stored === 'dark' ? stored : 'auto'
  } catch {
    return 'auto'
  }
}

function applyTheme(preference: Preference) {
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
}

export function setPreference(preference: Preference) {
  try {
    if (preference === 'auto') window.localStorage.removeItem(KEY)
    else window.localStorage.setItem(KEY, preference)
  } catch {
    // Storage may be blocked; the choice then lasts until the page closes.
  }
  current = preference
  applyTheme(preference)
}

let current: Preference | undefined
export function currentPreference(): Preference {
  return (current ??= readPreference())
}

// Apply once, then re-check every minute while the preference is automatic.
export function startTheme() {
  applyTheme(currentPreference())
  const timer = window.setInterval(() => {
    if (currentPreference() === 'auto') applyTheme('auto')
  }, 60000)
  return () => window.clearInterval(timer)
}
