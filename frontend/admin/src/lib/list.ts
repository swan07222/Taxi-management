// Paged list state shared by the record views.
import { ref } from 'vue'
import { api, type Area, type List, type Row } from './api'
import { run } from './session'

export function usePagedList(area: Area, filter: () => Record<string, string> = () => ({})) {
  const items = ref<Row[]>([])
  const more = ref(false)
  const page = ref(0)
  // Set when the last load failed, so the table offers a retry instead of saying the list is empty.
  const failed = ref(false)
  // Present when the service can count the matches cheaply.
  const total = ref<number>()
  const cursors: Array<{ id: string; createdAt: number } | undefined> = []
  // Publish the filter only alongside rows successfully returned for it.
  const resultFilter = ref<Record<string, string>>()
  async function load(next = 0, query = { ...filter() }) {
    // Cursors belong to the filter they were read with: a retry after a failed filter change starts over.
    if (resultFilter.value && JSON.stringify(query) !== JSON.stringify(resultFilter.value)) next = 0
    const before = next ? cursors[next] : undefined
    failed.value = false
    let list: List
    try {
      list = await api<List>(area, { before, filter: query, offset: before ? 0 : next * 20 })
    } catch (error) {
      failed.value = true
      throw error
    }
    cursors.length = next + 1
    const last = list.items[list.items.length - 1]
    if (last && typeof last.createdAt === 'number')
      cursors[next + 1] = { id: last._id, createdAt: last.createdAt }
    resultFilter.value = query
    items.value = list.items
    more.value = list.more
    total.value = typeof list.total === 'number' ? list.total : undefined
    page.value = next
  }
  // Waits for a running action, so a filter changed mid-load is still applied.
  const reload = (next = page.value) => run(() => load(next), { queue: true, key: area })
  return { items, more, page, failed, total, load, reload, resultFilter }
}
