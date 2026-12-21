// A driver can opt into a schedule using the phone's local clock.
export function driverTheme(preference: unknown, hour = new Date().getHours()): 'light' | 'dark' {
  return preference === 'dark' || (preference === 'auto' && (hour >= 19 || hour < 6)) ? 'dark' : 'light'
}

// Larger WeChat text settings should expand content without changing button hit areas.
export function typeScale() {
  const preferred = wx.getAppBaseInfo?.().fontSizeSetting || 16
  const scale = Math.min(1.25, Math.max(1, preferred / 16))
  return Object.entries({ s: 14, m: 16, l: 18, xl: 22, xxl: 28 })
    .map(([k, size]) => '--fs-' + k + ':' + Math.round(size * scale) + 'px')
    .join(';')
}

// Keep the native status bar and overscroll area in sync with the day and night headers.
export function paintChrome(dark: boolean) {
  const backgroundColor = dark ? '#15212c' : '#ffffff'
  wx.setNavigationBarColor({ frontColor: dark ? '#ffffff' : '#000000', backgroundColor })
  wx.setBackgroundColor({
    backgroundColor: dark ? '#0d1620' : '#f4f5f7',
    backgroundColorTop: backgroundColor,
  })
}
