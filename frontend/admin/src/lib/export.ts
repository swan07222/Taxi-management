import { api, type List } from './api'
import { display, exportColumns } from './columns'
import writeExcel from 'write-excel-file'
export async function exportOrders(
  filter: Record<string, string>,
  picked = Object.keys(exportColumns),
  progress?: (n: number) => void,
) {
  const keys = Object.keys(exportColumns).filter((k) => picked.includes(k))
  const rows = [keys.map((k) => ({ value: exportColumns[k], type: String }))]
  let before: { id: string; createdAt: number } | undefined
  while (true) {
    const page: List = await api('exportOrders', { filter, before })
    if (rows.length - 1 + page.items.length > 10000)
      throw Error('单次最多导出 10000 条订单，请按日期或其他条件缩小范围')
    for (const row of page.items) rows.push(keys.map((k) => ({ value: display(row, k), type: String })))
    progress?.(rows.length - 1)
    if (!page.more || !page.items.length) break
    const last = page.items[page.items.length - 1]
    if (typeof last.createdAt !== 'number' || last._id === before?.id) throw Error('分页失败，请刷新后重试')
    before = { id: last._id, createdAt: last.createdAt }
  }
  await writeExcel(rows, {
    fileName: '金达莱出行-叫车订单.xlsx',
    columns: keys.map(() => ({ width: 28 })),
  })
  return rows.length - 1
}
