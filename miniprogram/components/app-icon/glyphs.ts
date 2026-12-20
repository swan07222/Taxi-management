// Line icons drawn on a 24×24 grid, shipped as SVG files in /assets/icons (one per colour):
// no icon font download, so icons show even when a CDN is blocked or the network is slow.
// scripts/icons.cjs writes the files from this table; a test keeps them in sync.
const S = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
const glyphs: Record<string, string> = {
  screen: `<g ${S}><rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 18h4"/></g>`,
  taxi: `<g ${S}><path d="M3 17V11l2-5h14l2 5v6H3zm3 0v2m12-2v2M3 11h18m-15 3h2m8 0h2M10 3h4"/></g>`,
  help: `<g ${S}><circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01"/></g>`,
  feedback: `<g ${S}><path d="M6 4h12q3 0 3 3v8q0 3-3 3h-7l-5 3v-3q-3 0-3-3V7q0-3 3-3zm2 5h8m-8 4h5"/></g>`,
  settings: `<g ${S}><path d="M3 7h3m6 0h9M3 17h9m6 0h3"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/></g>`,
  user: `<g ${S}><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></g>`,
  call: `<path d="M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.37 2.3.57 3.6.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/>`,
  'navigation-arrow': `<path d="M12 2l7.5 19L12 17l-7.5 4z"/>`,
  time: `<g ${S}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></g>`,
  sound: `<g ${S}><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/></g>`,
  'sound-mute': `<g ${S}><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></g>`,
  gps: `<g ${S}><circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></g><circle cx="12" cy="12" r="2.5"/>`,
  'chevron-right': `<path ${S} d="M9 5l7 7-7 7"/>`,
  swap: `<path ${S} d="M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7"/>`,
  plus: `<path ${S} d="M12 4v16M4 12h16"/>`,
  arrow: `<path ${S} d="M3 12h18M13 4l8 8-8 8"/>`,
  close: `<path ${S} d="M6 6l12 12M18 6L6 18"/>`,
}
// The design tokens from app.wxss (light) and .theme-dark, as plain colours for the files.
export const tones: Record<string, { light: string; dark: string }> = {
  ink: { light: '#16160f', dark: '#f1f5f8' },
  'ink-2': { light: '#444447', dark: '#c3cfd7' },
  'ink-3': { light: '#606166', dark: '#a6b5bf' },
  brand: { light: '#16160f', dark: '#ffda58' },
  'on-brand': { light: '#ffffff', dark: '#16160f' },
  danger: { light: '#b62e31', dark: '#ff9994' },
}
export const names = Object.keys(glyphs)
export function svg(name: string, hex: string) {
  const body = glyphs[name]
  if (!body) return ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${hex}">${body.replace(/currentColor/g, hex)}</svg>\n`
}
// 'var(--ink-3)' or 'ink-3' -> '/assets/icons/chevron-right-ink-3.svg' (or -dark); '' for unknown names.
export function src(name: string, color: string, dark: boolean) {
  if (!glyphs[name]) return ''
  const tone = color.replace(/^var\(--(.+)\)$/, '$1') || 'ink'
  return `/assets/icons/${name}-${tones[tone] ? tone : 'ink'}${dark ? '-dark' : ''}.svg`
}
