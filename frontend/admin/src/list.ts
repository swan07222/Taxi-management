// Paged list state shared by the record views.
import { ref } from 'vue'
import { api, type Area, type List, type Row } from './api'
import { run } from './session'

export function usePagedList(area: Area, filter: () => Record<string, string> = () => ({})) {
  const items = ref<Row[]>([])
  const more = ref(false)
  const page = ref(0)
  const cursors: Array<{ id: string; createdAt: number } | undefined> = []
  async function load(next = 0) {
    const before = next ? cursors[next] : undefined
    const list = await api<List>(area, { before, filter: filter(), offset: before ? 0 : next * 20 })
    cursors.length = next + 1
    const last = list.items[list.items.length - 1]
    if (last && typeof last.createdAt === 'number')
      cursors[next + 1] = { id: last._id, createdAt: last.createdAt }
    items.value = list.items
    more.value = list.more
    page.value = next
  }
  // Waits for a running action, so a filter changed mid-load is still applied.
  const reload = (next = page.value) => run(() => load(next), { queue: true })
  return { items, more, page, load, reload }
}
