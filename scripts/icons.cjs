// Build-time SVG definitions stay outside the WeChat package.
const writeChanged = require('./write-changed.cjs')
const { clientRoot } = require('./wechat-project.cjs')
const { variants } = require('../.test-build/components/app-icon/glyphs')
const S =
  'fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"'
const glyphs = {
  search: `<path ${S} d="M17 10A7 7 0 1 1 3 10a7 7 0 1 1 14 0Zm-2 5 6 6"/>`,
  shield: `<path ${S} d="M12 2 3.5 5v6c0 5 4 9 8.5 11 4.5-2 8.5-6 8.5-11V5ZM8.5 12l2.5 2.5 4.5-5"/>`,
  star: `<path ${S} d="m12 2 3 6 7 1-5 5 1.3 7-6.3-3.4L5.7 21 7 14 2 9l7-1Z"/>`,
  nav: `<path ${S} d="m3 10 18-7-7 18-3-8Z"/>`,
  bell: `<path ${S} d="M4 17h16l-2-5V9a6 6 0 1 0-12 0v3ZM10 20q2 3 4 0"/>`,
  edit: `<path ${S} d="M16 4l4 4M3 21l5-1L21 7l-4-4L4 16ZM14 21h7"/>`,
  check: `<path ${S} d="m5 12 5 5 9-10"/>`,
  screen: `<g ${S}><rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 18h4"/></g>`,
  taxi: `<g ${S}><path d="M3 17V11l2-5h14l2 5v6H3zm3 0v2m12-2v2M3 11h18m-15 3h2m8 0h2M10 3h4"/></g>`,
  help: `<g ${S}><circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01"/></g>`,
  feedback: `<g ${S}><path d="M6 4h12q3 0 3 3v8q0 3-3 3h-7l-5 3v-3q-3 0-3-3V7q0-3 3-3zm2 5h8m-8 4h5"/></g>`,
  settings: `<g ${S}><path d="M3 7h3m6 0h9M3 17h9m6 0h3"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/></g>`,
  user: `<g ${S}><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></g>`,
  call: `<path d="M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.37 2.3.57 3.6.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/>`,
  time: `<g ${S}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></g>`,
  sound: `<g ${S}><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/></g>`,
  'sound-mute': `<g ${S}><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></g>`,
  gps: `<g ${S}><circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></g><circle cx="12" cy="12" r="2.5"/>`,
  'chevron-right': `<path ${S} d="M9 5l7 7-7 7"/>`,
  swap: `<path ${S} d="M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7"/>`,
  plus: `<path ${S} d="M12 4v16M4 12h16"/>`,
  arrow: `<path ${S} d="M3 12h18M13 4l8 8-8 8"/>`,
  close: `<path ${S} d="M6 6l12 12M18 6L6 18"/>`,
  home: `<g ${S}><path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/></g>`,
}
// The design tokens from app.wxss (day) and the night overrides in services/display.ts, as plain colours.
const tones = {
  danger: { light: '#b62e31', dark: '#ff9994' },
  ink: { light: '#16160f', dark: '#f5f5f2' },
  'ink-2': { light: '#555f6c', dark: '#c9c9c4' },
  'ink-3': { light: '#68717d', dark: '#a1a19b' },
  brand: { light: '#16160f', dark: '#ffd23f' },
  'on-accent': { light: '#16160f', dark: '#16160f' },
}

function files() {
  const out = {}
  for (const [name, styles] of Object.entries(variants)) {
    for (const tone of styles) {
      for (const night of [false, true]) {
        const hex = tones[tone][night ? 'dark' : 'light']
        const body = glyphs[name].replace(/currentColor/g, hex)
        out[name + '-' + tone + (night ? '-dark' : '') + '.svg'] =
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="' +
          hex +
          '">' +
          body +
          '</svg>\n'
      }
    }
  }
  return out
}
module.exports = { files }
if (require.main === module) {
  const dir = clientRoot + 'assets/icons/'
  // A hand-authored asset may live alongside generated icons.
  let written = 0
  for (const [name, body] of Object.entries(files())) {
    if (writeChanged(dir + name, body)) written++
  }
  console.log('Updated', written, 'icon files')
}
