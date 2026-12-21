// Second confirmation for actions that are hard to undo: a yes/no question, then typing 确认.
// The service also refuses these actions unless the request carries confirmed: true.
export function confirmTwice(question: string) {
  if (!window.confirm(question)) return false
  const typed = window.prompt('此操作不易撤销。请输入「确认」两个字继续：')
  return typed?.trim() === '确认'
}
// Money is stored in fen and entered in yuan.
export const yuan = (fen: unknown) => (typeof fen === 'number' ? (fen / 100).toFixed(2) : '—')
export const toFen = (text: string | number) => Math.round(Number(text) * 100)
