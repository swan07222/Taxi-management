import { config } from './config'
App({
  onLaunch() {
    // Do not carry vConsole from a previous debugging session into a fresh preview. Only development
    // builds can have it switched on, so trial and release users never pay for the call.
    if (wx.getAccountInfoSync?.().miniProgram.envVersion === 'develop')
      wx.setEnableDebug?.({ enableDebug: false, fail: () => {} })
    if (config.environment) wx.cloud.init({ env: config.environment, traceUser: false })
  },
})
