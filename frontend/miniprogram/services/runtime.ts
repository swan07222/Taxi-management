import { enabled } from './demo'
import { local } from './local'
import { config } from '../config'
import type { Simulator } from './simulator'
export const simulator: Simulator | null = !config.environment && enabled() ? local : null
