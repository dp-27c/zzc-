# 私人空间与私有简历独立鉴权服务部署指南

这套方案采用**分级密钥**，保证**私人数据明文与加密包均不进入 GitHub 公开仓库**：
- **私人空间主密钥（`OWNER_PASSCODES`）**：本人使用，解锁完整「私人空间」（含「密码箱」与「个人简历」）；
- **简历访客密钥（`RESUME_PASSCODES`）**：发给 HR / 访客使用，**仅可解锁「个人简历」**，服务端严格拦截其对「密码箱」的访问（HTTP 403）；
- 本地开发时，简历明文和 PDF 存放在 `.gitignore` 忽略目录 `docs/resume/private/`，密码箱明文存放在 `.gitignore` 忽略目录 `docs/private/private/vault.json`；
- 上线前，可用 `npm run resume:pack` 将简历加密打包为 `resume.vault`，用 `npm run vault:pack` 将密码箱加密打包为 `accounts.vault`（PBKDF2-SHA256 + AES-256-GCM）；
- 部署独立的后端鉴权服务（二选一：Cloudflare Workers 或自有 VPS / Node.js 服务器）后，密码箱既可上传本地加密包，也支持在网页端用主密钥解锁后**直接在线新增/编辑/删除并自动加密写回 KV/R2 或服务器磁盘**。

---

## 第一步：本地编辑与预览

1. 编辑本地私有文件（已加入 `.gitignore`，且在 VitePress `srcExclude` 中排除）：
   - `docs/resume/private/resume.json`：结构化简历数据（字段说明见 `docs/resume/resume.example.json`）
   - `docs/resume/private/resume.pdf`：你的完整可下载 PDF（替换为自己的精排 PDF 即可）
   - `docs/resume/private/dev-config.json`：本地分级测试密钥配置（支持以下字段）：
     ```json
     {
       "ownerPasscode": "zzc-owner-2026",
       "resumePasscode": "zzc-local-2026"
     }
     ```
     （旧配置中的 `devPasscode` 会自动作为简历访客密钥兼容生效；默认主密钥为 `zzc-owner-2026`，默认简历访客密钥为 `zzc-local-2026`。）
2. 运行 `npm run dev`，访问 `http://localhost:5173/zzc-/private/`：
   - 可点击「主密钥免密预览」体验完整「私人空间」（密码箱 + 个人简历）；
   - 也可点击「访客简历预览」或输入简历访客密钥，验证访客无法访问「密码箱」的分级隔离效果。

---

## 第二步：本地加密打包

本地确认简历内容与密码箱账号无误后，在仓库根目录运行：

```sh
# 打包简历（若部署在 Cloudflare Workers，建议加 --iterations 100000 以适配 Worker PBKDF2 上限）
npm run resume:pack -- --iterations 100000

# 打包密码箱（默认使用 100,000 次迭代，直接兼容 Cloudflare Workers 与 Node.js）
npm run vault:pack
```

按提示输入一个**高强度加密密钥**（至少 12 位，作为 `RESUME_VAULT_SECRET`；如需给密码箱单独加密密钥，可额外设置 `ACCOUNTS_VAULT_SECRET`），会生成：

- `docs/resume/private/resume.vault`（不会提交到 GitHub）
- `docs/private/private/accounts.vault`（不会提交到 GitHub；也可不预先上传，部署后端后直接在页面解锁创建，后端会自动加密写入）

---

## 第三步：部署独立鉴权后端（二选一）

### 方式 A：Cloudflare Workers + KV（免费、零运维）

> 提示：若希望国内直连更稳定，建议给 Worker 绑定一个自定义域名（如 `resume-api.你的域名.com`）。

1. 复制 `resume-server/cloudflare-worker/wrangler.toml.example` 为 `resume-server/cloudflare-worker/wrangler.toml`（已被 `.gitignore` 忽略）。
2. 在 `resume-server/cloudflare-worker/` 目录执行：

```sh
# 1. 登录 Cloudflare 并创建 KV 命名空间，将返回的 id 填入 wrangler.toml
npx wrangler login
npx wrangler kv namespace create RESUME_KV

# 2. 上传本地加密包（不经过 GitHub）
npx wrangler kv key put --binding=RESUME_KV "resume.vault" --path="../../docs/resume/private/resume.vault"
# 如已在本地录入密码箱账号，可一并上传（也支持上线后直接在网页端加密新增）：
npx wrangler kv key put --binding=RESUME_KV "accounts.vault" --path="../../docs/private/private/accounts.vault"

# 3. 写入后端密钥与分级访问密钥（随时可重新执行更换密码，无需重新打包）
npx wrangler secret put RESUME_VAULT_SECRET
npx wrangler secret put OWNER_PASSCODES
npx wrangler secret put RESUME_PASSCODES
npx wrangler secret put TOKEN_SECRET

# 4. 部署 Worker
npx wrangler deploy
```

> 安全建议：在 Cloudflare Dashboard → Security → WAF → Rate limiting rules 为 `/unlock` 路径添加一条按 IP 限频规则（如 1 分钟最多 5 次），防止分布式暴力尝试。

### 方式 B：自有服务器 / VPS（零依赖 Node.js 22+）

1. 将 `resume-server/node-server.mjs` 和 `resume-server/vault-format.mjs` 放到服务器目录，并将本地 `docs/resume/private/resume.vault` 上传到服务器上的 `resume-server/data/resume.vault`。
2. 在服务器创建 `resume-server/.env`（注意权限设为 `600`）：

```env
PORT=8787
HOST=127.0.0.1
TRUST_PROXY=true
RESUME_VAULT_PATH=./data/resume.vault
RESUME_VAULT_SECRET=你打包时使用的12位以上加密密钥
OWNER_PASSCODES=你的私人空间主密钥
RESUME_PASSCODES=发给HR的简历访客密钥1,发给HR的简历访客密钥2
TOKEN_SECRET=任意32位以上随机字符串
ALLOWED_ORIGINS=https://dp-27c.github.io
```

3. 使用 `systemd` / `pm2` 启动并配合 Nginx / Caddy 反代启用 HTTPS：

```sh
node resume-server/node-server.mjs
```

以后更新简历时，只需重新运行 `npm run resume:pack` 并覆盖服务器上的 `resume.vault`（Node 服务会自动检测文件修改时间并热重载，无需重启）。

---

## 第四步：关联到 GitHub Pages 前端

1. 打开 GitHub 仓库 → **Settings → Secrets and variables → Actions → Variables**。
2. 新建一个 Repository Variable（非 Secret，仅保存 API 域名）：
   - Name：`VITE_RESUME_API_BASE`
   - Value：你的独立后端 HTTPS 地址，例如 `https://resume-api.example.com`（末尾不要带斜杠）
3. 重新推送或手动触发一次 GitHub Pages 构建即可生效。
