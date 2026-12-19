import { local } from './local'
import { config } from '../config'
import type { Simulator } from './contract'
export const simulator: Simulator | null =
  !config.environment && wx.getAccountInfoSync().miniProgram.envVersion === 'develop' ? local : null
