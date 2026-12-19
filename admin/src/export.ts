import { api, type List } from './api'
import { display, columns } from './columns'
import writeExcel from 'write-excel-file'
export async function exportOrders(filter: Record<string, string>) {
  const fields = { _id: '订单编号', ...columns.orders }
  const rows = [Object.values(fields).map((value) => ({ value, type: String }))]
  let more = true
  while (more) {
    const page: List = await api('exportOrders', { filter, offset: rows.length - 1 })
    for (const row of page.items)
      rows.push(Object.keys(fields).map((k) => ({ value: display(row, k), type: String })))
    more = page.more && page.items.length > 0
  }
  await writeExcel(rows, {
    fileName: '金达莱出行-叫车订单.xlsx',
    columns: Object.keys(fields).map(() => ({ width: 28 })),
  })
}
