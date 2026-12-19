// Paged list state shared by the record views.
import { ref } from 'vue'
import { api, type Area, type List, type Row } from './api'
import { run } from './session'

export function usePagedList(area: Area, filter: () => Record<string, string> = () => ({})) {
  const items = ref<Row[]>([])
  const more = ref(false)
  const page = ref(0)
  async function load(next = 0) {
    const list = await api<List>(area, { offset: next * 20, filter: filter() })
    items.value = list.items
    more.value = list.more
    page.value = next
  }
  const reload = (next = page.value) => run(() => load(next))
  return { items, more, page, load, reload }
}
