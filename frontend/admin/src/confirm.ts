// The console's one confirmation dialog (components/AskDialog.vue, mounted once in App.vue), in
// place of window.confirm and window.prompt.
import { shallowRef } from 'vue'

export type AskOptions = {
  title: string
  message?: string
  confirmText?: string
  // Red confirm button for actions that stop accounts, remove data or take work away from someone.
  danger?: boolean
  // A required text field, such as a reason the service records.
  input?: { label: string; placeholder?: string; maxlength?: number }
  // Hard-to-undo actions also need 确认 typed in.
  typed?: boolean
}
type Asking = AskOptions & { resolve: (value: string | undefined) => void }
export const asking = shallowRef<Asking>()
export function settle(value: string | undefined) {
  const current = asking.value
  asking.value = undefined
  current?.resolve(value)
}
// Resolves to the trimmed text ('' without an input field), or undefined when cancelled.
export function ask(options: AskOptions) {
  settle(undefined)
  return new Promise<string | undefined>((resolve) => (asking.value = { ...options, resolve }))
}
export const confirmOnce = async (message: string, options: Partial<AskOptions> = {}) =>
  (await ask({ title: '请确认', message, ...options })) !== undefined
// Second confirmation for actions that are hard to undo: the question, then typing 确认.
// The service also refuses these actions unless the request carries confirmed: true.
export const confirmTwice = async (message: string, options: Partial<AskOptions> = {}) =>
  (await ask({ title: '此操作不易撤销', message, danger: true, typed: true, ...options })) !== undefined
// A required reason, with the double confirmation when typed is set.
export const askReason = (title: string, label: string, options: Partial<AskOptions> = {}) =>
  ask({ title, input: { label, maxlength: 100 }, ...options })

// Money is stored in fen and entered in yuan.
export const yuan = (fen: unknown) => (typeof fen === 'number' ? (fen / 100).toFixed(2) : '—')
export const toFen = (text: string | number) => Math.round(Number(text) * 100)
