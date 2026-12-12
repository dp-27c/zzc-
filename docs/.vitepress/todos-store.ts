import { shallowRef } from 'vue'
import initialTodosRaw from './life-todos.json'
import { normalizeTodoList, type TodoItem } from './todo-types'

export const builtTodosRef = shallowRef<TodoItem[]>(normalizeTodoList(initialTodosRaw))

if (import.meta.hot) {
  import.meta.hot.accept('./life-todos.json', newModule => {
    const next = newModule?.default
    if (Array.isArray(next)) {
      builtTodosRef.value = normalizeTodoList(next)
    }
  })
}
