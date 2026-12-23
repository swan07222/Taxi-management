// Every icon ships in day and night colours. Run npm run icons after changing this list.
export const variants: Record<string, string[]> = {
  search: ['ink'],
  shield: ['danger'],
  star: ['ink', 'ink-2'],
  nav: ['ink'],
  bell: ['ink', 'ink-2'],
  edit: ['ink'],
  check: ['on-accent'],
  screen: ['ink'],
  taxi: ['ink', 'on-accent'],
  help: ['ink'],
  feedback: ['ink'],
  settings: ['ink'],
  user: ['ink', 'ink-2'],
  home: ['ink', 'ink-2'],
  call: ['ink'],
  time: ['ink', 'ink-2', 'on-accent'],
  sound: ['brand'],
  'sound-mute': ['ink-2'],
  gps: ['ink', 'brand'],
  'chevron-right': ['ink', 'ink-3'],
  swap: ['ink'],
  plus: ['ink'],
  arrow: ['on-accent'],
  close: ['ink-2'],
}
export function src(name: string, color: string, dark: boolean) {
  const tone = color.replace(/^var\(--(.+)\)$/, '$1') || 'ink'
  const available = variants[name]
  if (!Array.isArray(available) || !available.includes(tone)) return ''
  return '/assets/icons/' + name + '-' + tone + (dark ? '-dark' : '') + '.svg'
}
