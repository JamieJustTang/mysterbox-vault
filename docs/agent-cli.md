# Agent CLI 使用与端到端测试

## 前置条件

- macOS 设备已安装 MysterBox
- MysterBox 已打开并解锁保险库
- Node.js 18 或更高版本
- 项目依赖已安装

项目内 CLI 可以通过 npm 运行：

```bash
npm run mysterbox -- agent status --json
```

也可以把 `cli/mysterbox.mjs` 安装为 `mysterbox` 命令后直接调用。

## 首次配对

先检查应用和保险库状态：

```bash
npm run mysterbox -- agent status --json
```

请求完整卡片读取权限：

```bash
npm run mysterbox -- agent pair \
  --name "My Local Agent" \
  --permission read_full_card \
  --json
```

MysterBox 窗口会显示配对请求。批准后，agent 公钥和权限会保存到：

```text
~/Library/Application Support/MysterBox/agent-policies.json
```

agent 私钥优先保存到 macOS Keychain。Keychain 不可用时使用用户目录下的 0600 文件。

## 读取完整 VaultCard

申请短时租约：

```bash
LEASE_JSON=$(npm run mysterbox -- agent lease \
  --permission read_full_card \
  --ttl 300 \
  --max-uses 20 \
  --json)
export MYSTERBOX_LEASE=$(printf '%s' "$LEASE_JSON" | jq -r '.data.lease')
```

先搜索 metadata：

```bash
npm run mysterbox -- vault search \
  --query "github" \
  --lease "$MYSTERBOX_LEASE" \
  --json
```

再读取完整卡片：

```bash
npm run mysterbox -- vault get-card \
  --id <card-id> \
  --lease "$MYSTERBOX_LEASE" \
  --json
```

在执行 `get-card` 前，agent 必须向用户明确请求本次读取权限，并说明目标账户或账户类别、需要的字段类别和用途。例如“读取 GitHub 账户的密码用于本次登录”，或“读取 `Agent管理` 标签下账户的 TOTP”。metadata 搜索只用于定位候选卡片，不代表用户同意读取密码、TOTP、备注、附件或自定义字段。

完整卡片可能包含密码、TOTP、备注、自定义字段、附件和本地图标。agent 不应把这些字段写入日志、临时文件或用户可见消息。

## 转换旧 vlt

转换要求应用当前打开并解锁旧 `.vlt`，同时使用一次性的 `export` 租约：

```bash
LEASE_JSON=$(npm run mysterbox -- agent lease \
  --permission export \
  --ttl 300 \
  --max-uses 1 \
  --json)
export MYSTERBOX_LEASE=$(printf '%s' "$LEASE_JSON" | jq -r '.data.lease')

npm run mysterbox -- vault convert \
  /path/to/vault.vlt \
  --output /path/to/vault.vlt2 \
  --lease "$MYSTERBOX_LEASE" \
  --json
```

Broker 使用当前解锁会话完成加密，原 `.vlt` 保持不变，`.vlt2` 通过原子写入生成。

创建新卡片可以直接依据用户的创建指令执行，不需要额外读取秘密字段的确认。agent 进行卡片整理时可以维护标签，建议把 agent 新建或维护的卡片归入 `Agent管理` 等明确标签，同时保留已有标签并先确认标签作用范围。

## 端到端测试

### 自动检查

```bash
npm run test:e2e
```

这会运行 TypeScript 检查、Vite 构建、vlt/vlt2 往返测试、Rust 检查、skill 校验，以及未启动应用时 CLI 返回 `VAULT_LOCKED` 的检查。

### 真实应用流程

1. 运行 `npm run tauri:dev` 或打开已构建的 MysterBox
2. 创建一个临时保险库，加入一条测试卡片
3. 执行 `agent status`
4. 执行 `agent pair --permission read_full_card`，在窗口中批准
5. 申请 `read_full_card` 租约并执行 `vault get-card`
6. 锁定保险库，确认原租约返回 `VAULT_LOCKED` 或失效错误
7. 重新打开旧 `.vlt`，申请 `export` 租约并执行 `vault convert`
8. 确认旧 `.vlt` 哈希未变化，生成的 `.vlt2` 可以重新打开
9. 退出应用后再次启动，确认已批准 agent 策略仍存在
10. 撤销 agent，确认新的租约请求返回 `PERMISSION_DENIED`

打包 macOS 应用时，先生成 release 二进制，再显式刷新 DMG，避免只更新二进制而沿用旧安装包：

```bash
npm run tauri:build
npx @tauri-apps/cli bundle --bundles dmg
```

安装 DMG 后，至少用一个已知测试密码的临时 `.vlt2` 完成一次桌面解锁，再验证真实库。桌面端的 Argon2id `.vlt2` 解密走 Rust core，浏览器构建继续使用 `hash-wasm`。

### 关键验收点

- 未配对 agent 不能读取卡片
- `read_full_card` 以外的租约不能调用 `get-card`
- 租约超时和超次数后调用失败
- 转换失败不覆盖旧文件
- 策略文件只包含 agent 公钥与权限，不包含 vault 数据
