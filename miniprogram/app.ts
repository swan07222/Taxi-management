import { config } from './config'
App({
  onLaunch() {
    if (config.environment) wx.cloud.init({ env: config.environment, traceUser: false })
  },
})
