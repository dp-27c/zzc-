import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ViteDevServer } from 'vite'
import {
  atomicWriteUtf8,
  createSerializedRunner,
  enforceLocalDevApiGuard
} from './dev-api-guard'
import {
  formatTodoTimestamp,
  isTodoPriority,
  normalizeTodoList,
  type TodoItem,
  type TodoPriority
} from './todo-types'

const vitepressDir = path.dirname(fileURLToPath(import.meta.url))
const todosJsonPath = path.join(vitepressDir, 'life-todos.json')

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  const maxBytes = 256 * 1024

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > maxBytes) {
      throw new Error('请求体过大。')
    }
    chunks.push(buf)
  }

  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {} as T
  return JSON.parse(text) as T
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function readTodosFromDisk(): Promise<TodoItem[]> {
  try {
    const raw = await fs.readFile(todosJsonPath, 'utf8')
    return normalizeTodoList(JSON.parse(raw))
  } catch {
    return []
  }
}

const runTodoSerialized = createSerializedRunner()

async function writeTodosToDisk(todos: TodoItem[]): Promise<void> {
  await atomicWriteUtf8(todosJsonPath, `${JSON.stringify(todos, null, 2)}\n`)
}

function invalidateTodosModule(server: ViteDevServer) {
  for (const [id, mod] of server.moduleGraph.idToModuleMap) {
    if (id.includes('life-todos.json')) {
      server.moduleGraph.invalidateModule(mod)
    }
  }
}

function sanitizeDueDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error('截止日期格式无效，应为 YYYY-MM-DD。')
  }
  return trimmed
}

export function todoDevPlugin(): Plugin {
  return {
    name: 'zzc-life-todo-dev-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || ''
        const pathname = rawUrl.split('?')[0]
        if (!pathname.includes('/__todo-api/')) return next()

        if (!enforceLocalDevApiGuard(req, res)) return

        if (pathname.endsWith('/__todo-api/health') && req.method === 'GET') {
          sendJson(res, 200, { ok: true, mode: 'local-fs' })
          return
        }

        if (pathname.endsWith('/__todo-api/list') && req.method === 'GET') {
          try {
            const todos = await readTodosFromDisk()
            sendJson(res, 200, { ok: true, todos })
          } catch (err) {
            const message = err instanceof Error ? err.message : '读取待办列表失败。'
            sendJson(res, 500, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__todo-api/create') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              title?: unknown
              description?: unknown
              priority?: unknown
              tag?: unknown
              dueDate?: unknown
            }>(req)

            const title = typeof body.title === 'string' ? body.title.trim() : ''
            if (!title) {
              throw new Error('请输入待办事项标题。')
            }

            const description =
              typeof body.description === 'string'
                ? body.description.replace(/\r\n/g, '\n').trim()
                : ''
            const priority: TodoPriority = isTodoPriority(body.priority) ? body.priority : 'medium'
            const tag =
              typeof body.tag === 'string' && body.tag.trim()
                ? body.tag.trim().slice(0, 20)
                : undefined
            const dueDate = sanitizeDueDate(body.dueDate)
            const now = formatTodoTimestamp()

            const todo: TodoItem = {
              id: `todo-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
              title,
              description,
              completed: false,
              priority,
              ...(tag ? { tag } : {}),
              ...(dueDate ? { dueDate } : {}),
              createdAt: now,
              updatedAt: now
            }

            const nextTodos = await runTodoSerialized(async () => {
              const todos = await readTodosFromDisk()
              const updatedList = [todo, ...todos]
              await writeTodosToDisk(updatedList)
              return updatedList
            })
            invalidateTodosModule(server)

            sendJson(res, 200, { ok: true, todo, todos: nextTodos })
          } catch (err) {
            const message = err instanceof Error ? err.message : '新增待办失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__todo-api/update') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{
              id?: unknown
              title?: unknown
              description?: unknown
              completed?: unknown
              priority?: unknown
              tag?: unknown
              dueDate?: unknown
            }>(req)

            const id = typeof body.id === 'string' ? body.id.trim() : ''
            if (!id) throw new Error('缺少待办 ID。')

            const result = await runTodoSerialized(async () => {
              const todos = await readTodosFromDisk()
              const index = todos.findIndex(item => item.id === id)
              if (index < 0) return null

              const prev = todos[index]
              let nextTitle = prev.title
              if (body.title !== undefined) {
                if (typeof body.title !== 'string' || !body.title.trim()) {
                  throw new Error('待办事项标题不能为空。')
                }
                nextTitle = body.title.trim()
              }

              const nextDescription =
                body.description !== undefined
                  ? typeof body.description === 'string'
                    ? body.description.replace(/\r\n/g, '\n').trim()
                    : prev.description
                  : prev.description

              const nextCompleted =
                body.completed !== undefined
                  ? Boolean(body.completed)
                  : prev.completed

              const nextPriority: TodoPriority =
                body.priority !== undefined
                  ? isTodoPriority(body.priority)
                    ? body.priority
                    : prev.priority
                  : prev.priority

              let nextTag = prev.tag
              if (body.tag !== undefined) {
                nextTag =
                  typeof body.tag === 'string' && body.tag.trim()
                    ? body.tag.trim().slice(0, 20)
                    : undefined
              }

              let nextDueDate = prev.dueDate
              if (body.dueDate !== undefined) {
                nextDueDate = sanitizeDueDate(body.dueDate)
              }

              const updated: TodoItem = {
                id: prev.id,
                title: nextTitle,
                description: nextDescription,
                completed: nextCompleted,
                priority: nextPriority,
                ...(nextTag ? { tag: nextTag } : {}),
                ...(nextDueDate ? { dueDate: nextDueDate } : {}),
                createdAt: prev.createdAt,
                updatedAt: formatTodoTimestamp()
              }

              const nextTodos = [...todos]
              nextTodos[index] = updated
              await writeTodosToDisk(nextTodos)
              return { updated, nextTodos }
            })

            if (!result) {
              sendJson(res, 404, { error: '未找到对应的待办事项，可能已被删除。' })
              return
            }

            invalidateTodosModule(server)
            sendJson(res, 200, { ok: true, todo: result.updated, todos: result.nextTodos })
          } catch (err) {
            const message = err instanceof Error ? err.message : '更新待办失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        if (pathname.endsWith('/__todo-api/delete') && req.method === 'POST') {
          try {
            const body = await readJsonBody<{ id?: unknown }>(req)
            const id = typeof body.id === 'string' ? body.id.trim() : ''
            if (!id) throw new Error('缺少待办 ID。')

            const nextTodos = await runTodoSerialized(async () => {
              const todos = await readTodosFromDisk()
              const filtered = todos.filter(item => item.id !== id)
              if (filtered.length === todos.length) return null
              await writeTodosToDisk(filtered)
              return filtered
            })
            if (!nextTodos) {
              sendJson(res, 404, { error: '未找到对应的待办事项。' })
              return
            }

            invalidateTodosModule(server)
            sendJson(res, 200, { ok: true, deletedId: id, todos: nextTodos })
          } catch (err) {
            const message = err instanceof Error ? err.message : '删除待办失败。'
            sendJson(res, 400, { error: message })
          }
          return
        }

        next()
      })
    }
  }
}
