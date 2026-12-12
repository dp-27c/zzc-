export type TodoPriority = 'high' | 'medium' | 'low'

export interface TodoItem {
  id: string
  title: string
  description: string
  completed: boolean
  priority: TodoPriority
  tag?: string
  dueDate?: string
  createdAt: string
  updatedAt: string
}

export const todoPriorityLabels: Record<TodoPriority, string> = {
  high: '高',
  medium: '中',
  low: '低'
}

export function isTodoPriority(value: unknown): value is TodoPriority {
  return value === 'high' || value === 'medium' || value === 'low'
}

export function formatTodoTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function normalizeTodoItem(raw: unknown): TodoItem | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const id = typeof obj.id === 'string' ? obj.id.trim() : ''
  const title = typeof obj.title === 'string' ? obj.title.trim() : ''
  if (!id || !title) return null

  const description =
    typeof obj.description === 'string'
      ? obj.description.replace(/\r\n/g, '\n').trim()
      : ''
  const completed = obj.completed === true
  const priority: TodoPriority = isTodoPriority(obj.priority) ? obj.priority : 'medium'
  const tag = typeof obj.tag === 'string' && obj.tag.trim() ? obj.tag.trim() : undefined
  const dueDate =
    typeof obj.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dueDate.trim())
      ? obj.dueDate.trim()
      : undefined
  const fallbackTime = formatTodoTimestamp()
  const createdAt =
    typeof obj.createdAt === 'string' && obj.createdAt.trim()
      ? obj.createdAt.trim()
      : fallbackTime
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
      ? obj.updatedAt.trim()
      : createdAt

  return {
    id,
    title,
    description,
    completed,
    priority,
    tag,
    dueDate,
    createdAt,
    updatedAt
  }
}

export function normalizeTodoList(raw: unknown): TodoItem[] {
  if (!Array.isArray(raw)) return []
  const items: TodoItem[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    const item = normalizeTodoItem(entry)
    if (item && !seen.has(item.id)) {
      seen.add(item.id)
      items.push(item)
    }
  }
  return items
}
