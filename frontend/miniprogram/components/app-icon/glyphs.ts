// Only variants used in WXML are bundled. Run npm run icons after changing this list.
export const variants: Record<string, string[]> = {
  screen: ['ink', 'ink-dark'],
  taxi: ['ink', 'ink-dark'],
  help: ['ink', 'ink-dark'],
  feedback: ['ink', 'ink-dark'],
  settings: ['ink', 'ink-dark'],
  user: ['ink', 'ink-dark'],
  call: ['ink', 'ink-dark'],
  time: ['ink', 'ink-dark', 'ink-2'],
  sound: ['ink', 'ink-dark', 'brand', 'brand-dark'],
  'sound-mute': ['ink', 'ink-dark', 'ink-2', 'ink-2-dark'],
  gps: ['ink', 'brand'],
  'chevron-right': ['ink', 'ink-dark', 'ink-3', 'ink-3-dark'],
  swap: ['ink', 'ink-dark'],
  plus: ['ink'],
  arrow: ['ink'],
  close: ['ink-2'],
}
export function src(name: string, color: string, dark: boolean) {
  const tone = color.replace(/^var\(--(.+)\)$/, '$1') || 'ink'
  const style = tone + (dark ? '-dark' : '')
  const available = variants[name]
  if (!Array.isArray(available) || !available.includes(style)) return ''
  return '/assets/icons/' + name + '-' + style + '.svg'
}
