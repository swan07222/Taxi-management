import { config } from './config'
App({
  onLaunch() {
    // Do not carry vConsole from a previous debugging session into a fresh preview.
    wx.setEnableDebug?.({ enableDebug: false, fail: () => {} })
    if (config.environment) wx.cloud.init({ env: config.environment, traceUser: false })
  },
})
