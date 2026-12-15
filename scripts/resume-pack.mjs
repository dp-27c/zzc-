import fs from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  WORKER_SAFE_PBKDF2_ITERATIONS,
  packVault,
  unpackVault
} from '../resume-server/vault-format.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')
const privateDir = path.join(repoRoot, 'docs', 'resume', 'private')
const defaultJsonPath = path.join(privateDir, 'resume.json')
const defaultPdfPath = path.join(privateDir, 'resume.pdf')
const defaultOutPath = path.join(privateDir, 'resume.vault')

function parseArgs(argv) {
  const opts = {
    jsonPath: defaultJsonPath,
    pdfPath: defaultPdfPath,
    outPath: defaultOutPath,
    iterations: WORKER_SAFE_PBKDF2_ITERATIONS
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json' && argv[i + 1]) {
      opts.jsonPath = path.resolve(argv[++i])
    } else if (arg === '--pdf' && argv[i + 1]) {
      opts.pdfPath = path.resolve(argv[++i])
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
      reject(new Error('非交互终端请通过环境变量 RESUME_VAULT_SECRET 传入加密密钥。'))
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
    console.error(`错误：未找到简历数据文件 ${opts.jsonPath}`)
    console.error('请先将 docs/resume/resume.example.json 复制到 docs/resume/private/resume.json 并填写内容。')
    process.exit(1)
  }

  let resume
  try {
    const rawJson = (await fs.readFile(opts.jsonPath, 'utf8')).replace(/^\uFEFF/, '')
    resume = JSON.parse(rawJson)
  } catch (err) {
    console.error(`错误：解析 ${opts.jsonPath} 失败：`, err instanceof Error ? err.message : err)
    process.exit(1)
  }

  if (!resume?.profile?.name || typeof resume.profile.name !== 'string') {
    console.error('错误：resume.json 缺少有效的 profile.name 字段。')
    process.exit(1)
  }

  let pdfBytes = null
  if (await fileExists(opts.pdfPath)) {
    const buf = await fs.readFile(opts.pdfPath)
    const header = buf.subarray(0, 5).toString('ascii')
    if (header !== '%PDF-') {
      console.error(`错误：${opts.pdfPath} 不是有效的 PDF 文件（文件头不是 %PDF-）。`)
      process.exit(1)
    }
    pdfBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  } else {
    console.warn(`提示：未找到 ${opts.pdfPath}，本次仅打包 JSON 简历数据（网页端仍支持打印导出 A4）。`)
  }

  let secret = process.env.RESUME_VAULT_SECRET?.trim() || ''
  if (!secret) {
    secret = (await promptSecret('请输入用于加密 resume.vault 的密钥（至少 12 位）: ')).trim()
    const confirm = (await promptSecret('请再次输入密钥确认: ')).trim()
    if (secret !== confirm) {
      console.error('错误：两次输入的密钥不一致。')
      process.exit(1)
    }
  }

  if (secret.length < 12) {
    console.error('错误：为保证加密强度，RESUME_VAULT_SECRET 长度至少需要 12 位。')
    process.exit(1)
  }

  const pdfFileName =
    typeof resume.pdfFileName === 'string' && resume.pdfFileName.trim()
      ? resume.pdfFileName.trim()
      : 'resume.pdf'

  if (opts.iterations > WORKER_SAFE_PBKDF2_ITERATIONS) {
    console.warn(
      `警告：迭代次数 ${opts.iterations} 超过 Cloudflare Workers 上限 (${WORKER_SAFE_PBKDF2_ITERATIONS})，仅适用于自建 Node 后端。`
    )
  }
  console.log(`正在使用 PBKDF2-SHA256 (${opts.iterations} 次) + AES-256-GCM 加密打包…`)
  const vaultBytes = await packVault({
    resume,
    pdfBytes,
    pdfFileName,
    secret,
    iterations: opts.iterations
  })

  await fs.mkdir(path.dirname(opts.outPath), { recursive: true })
  await fs.writeFile(opts.outPath, vaultBytes)

  // Immediate round-trip verification
  const verified = await unpackVault(vaultBytes, secret)
  if (verified.resume?.profile?.name !== resume.profile.name) {
    throw new Error('加密包自检失败：解包结果与原数据不一致。')
  }
  if (pdfBytes && (!verified.pdfBytes || verified.pdfBytes.length !== pdfBytes.length)) {
    throw new Error('加密包自检失败：PDF 字节长度不一致。')
  }

  console.log('')
  console.log('打包与自检成功！')
  console.log(`- 输出文件：${opts.outPath} (${formatBytes(vaultBytes.length)})`)
  console.log(`- 包含简历：${resume.profile.name} (${resume.updatedAt || '未标注日期'})`)
  console.log(`- 包含 PDF：${pdfBytes ? `${pdfFileName} (${formatBytes(pdfBytes.length)})` : '无'}`)
  console.log('- 隐私提醒：该文件位于 .gitignore 忽略目录中，不会被推送到 GitHub；请上传至你的独立后端存储（Cloudflare R2/KV 或自有服务器）。')
}

main().catch(err => {
  console.error('打包失败：', err instanceof Error ? err.message : err)
  process.exit(1)
})
