import fs from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  WORKER_SAFE_PBKDF2_ITERATIONS,
  packPasswordVault,
  sanitizeAccountVaultData,
  unpackPasswordVault
} from '../resume-server/vault-format.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')
const privateVaultDir = path.join(repoRoot, 'docs', 'private', 'private')
const defaultJsonPath = path.join(privateVaultDir, 'vault.json')
const defaultOutPath = path.join(privateVaultDir, 'accounts.vault')

function parseArgs(argv) {
  const opts = {
    jsonPath: defaultJsonPath,
    outPath: defaultOutPath,
    iterations: WORKER_SAFE_PBKDF2_ITERATIONS
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json' && argv[i + 1]) {
      opts.jsonPath = path.resolve(argv[++i])
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outPath = path.resolve(argv[++i])
    } else if (arg === '--iterations' && argv[i + 1]) {
      const n = Number(argv[++i])
      if (Number.isFinite(n) && n >= 10_000 && n <= 1_000_000) {
        opts.iterations = Math.floor(n)
      }
    }
  }
  return opts
}

function promptSecret(promptText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('非交互终端请通过环境变量 ACCOUNTS_VAULT_SECRET（或 RESUME_VAULT_SECRET）传入加密密钥。'))
      return
    }

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true
    })

    const origWrite = rl._writeToOutput
    rl._writeToOutput = function writeMasked(str) {
      if (str.includes(promptText) || str === '\r\n' || str === '\n') {
        origWrite.call(this, str)
      }
    }

    rl.question(promptText, answer => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer)
    })
  })
}

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath)
    return true
  } catch {
    return false
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))

  if (!(await fileExists(opts.jsonPath))) {
    console.error(`错误：未找到本地密码箱数据文件 ${opts.jsonPath}`)
    console.error('请先运行 npm run dev，在「私人空间 → 密码箱」中添加账号信息，或参考 docs/private/vault.example.json 创建该文件。')
    process.exit(1)
  }

  let rawVault
  try {
    const rawText = (await fs.readFile(opts.jsonPath, 'utf8')).replace(/^\uFEFF/, '')
    rawVault = JSON.parse(rawText)
  } catch (err) {
    console.error(`错误：解析 ${opts.jsonPath} 失败：`, err instanceof Error ? err.message : err)
    process.exit(1)
  }

  const vault = sanitizeAccountVaultData(rawVault)

  let secret = (process.env.ACCOUNTS_VAULT_SECRET || process.env.RESUME_VAULT_SECRET || '').trim()
  if (!secret) {
    secret = (await promptSecret('请输入用于加密 accounts.vault 的密钥（至少 12 位）: ')).trim()
    const confirm = (await promptSecret('请再次输入密钥确认: ')).trim()
    if (secret !== confirm) {
      console.error('错误：两次输入的密钥不一致。')
      process.exit(1)
    }
  }

  if (secret.length < 12) {
    console.error('错误：为保证加密强度，加密密钥长度至少需要 12 位。')
    process.exit(1)
  }

  console.log(`正在使用 PBKDF2-SHA256 (${opts.iterations} 次) + AES-256-GCM 加密打包密码箱…`)
  const vaultBytes = await packPasswordVault({
    vault,
    secret,
    iterations: opts.iterations
  })

  await fs.mkdir(path.dirname(opts.outPath), { recursive: true })
  await fs.writeFile(opts.outPath, vaultBytes)

  // Immediate round-trip verification
  const verified = await unpackPasswordVault(vaultBytes, secret)
  if (!Array.isArray(verified.vault?.items) || verified.vault.items.length !== vault.items.length) {
    throw new Error('加密包自检失败：解包结果条目数量与原数据不一致。')
  }

  console.log('')
  console.log('密码箱打包与自检成功！')
  console.log(`- 输出文件：${opts.outPath} (${formatBytes(vaultBytes.length)})`)
  console.log(`- 包含条目：${vault.items.length} 条账号信息`)
  console.log('- 隐私提醒：该文件位于 .gitignore 忽略目录中，不会被推送到 GitHub；请上传至独立后端（Cloudflare KV/R2 或自有服务器），或在网页端解锁后直接在线加密写入。')
}

main().catch(err => {
  console.error('打包失败：', err instanceof Error ? err.message : err)
  process.exit(1)
})
