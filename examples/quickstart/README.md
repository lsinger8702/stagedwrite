# 快速上手

一条命令看完 StagedWrite 的主流程：**初始意图 → 预检诊断 → 精确修复 → 真实写入 → 防重复 → 重开核对**。

```sh
npm ci
npm run quickstart:offline   # 离线：模拟 Stripe，不联网，不需要账号
npm run quickstart           # 真实：写入你的 Stripe 测试环境
```

需要 Node.js 22.13+（使用 `node:sqlite`），真实模式还需要 PATH 中有 `curl`。

## 场景

用户说：“帮我上架 Team 套餐：每月 19 美元，年付送两个月。”

脚本里固定了一份模型可能生成的初始意图：结构完全合法，但有两处业务错误。

| 节点 | 模型给的值 | 问题 |
|---|---|---|
| Product | `Team plan (…)` | — |
| 月付 Price | 19.00 USD / month | — |
| 年付 Price | 228.00 **EUR** / year | 币种和月付不一致；没有“送两个月” |

## 运行时会看到什么

1. **create**：用这份初始意图创建 Draft。
2. **preflight**：两条示例业务规则命中，返回 `blocked`。每条诊断给出精确坐标（如 `/nodes/<ref>/fields/currency`）、原因、提示，以及可选的候选值或修复 OP。**这时远端写请求是 0 个。**
3. **edit**：脚本代替模型/用户选了规则给出的建议，只提交两条 `set`（年付的 `currency` 和 `amount`），不重新生成整份请求。重新预检通过。
4. **publish**：创建 1 个 Product 和 2 个 Price。Price 依赖 Product 的远端 ID，由库按依赖顺序注入。
5. **重复 publish**：返回同一个 Run，远端请求 0 个。
6. **关闭并重开 SQLite**：读出 Draft 状态和每个节点的远端 ID（Binding），再用只读 GET 核对远端确实是 1 个 Product、2 个 Price。

最后会打印本次和累计的写/读请求数，以及完整请求记录 `trace.json` 的位置。

**再次运行同一命令**会打开同一个 Draft，发现已经发布完成，只做核对，不再创建任何资源。离线模式想重新演示，删掉 `.quickstart/offline` 即可。

## 真实模式的准备

1. 登录 [Stripe Dashboard](https://dashboard.stripe.com)，切到测试模式或沙盒，复制 Secret key（`sk_test_…`）。更稳妥的做法是创建只有 **Products / Prices 写权限**的受限密钥（`rk_test_…`）。
2. 在仓库根目录：

   ```sh
   cp examples/stripe/.env.example .env.stripe
   ```

   把密钥填进 `STRIPE_SECRET_KEY`。`STRIPE_SANDBOX_ACCOUNT` 本例不需要。`.env.stripe` 已被 Git 忽略，不要把密钥写进命令行或截图。
3. `npm run quickstart`

脚本拒绝 live key 和 publishable key；不会创建付款或订阅。每个新的状态目录都会在测试环境里创建一组新的 Product/Price，用完可以在 Dashboard 手动归档。

## 状态目录

默认是 `.quickstart/live` 或 `.quickstart/offline`（已被 Git 忽略），可以用 `-- --state-dir=PATH` 指定：

| 文件 | 内容 |
|---|---|
| `manifest.json` | 模式、目标身份、Draft ID、发布凭据 |
| `state.sqlite` | 权威执行事实：Draft、Run、Binding |
| `trace.json` | 每次运行的实际 HTTP 请求和响应（不含密钥） |
| `fake-stripe.json` | 仅离线模式：模拟远端的数据 |

同一个目录不能在离线和真实模式之间切换，也不能换一把密钥继续用。中途被打断时，用同一个命令、同一个目录再运行一次即可继续；**不要换新目录重来**，那会在远端再建一组资源。

## 这个示例没有覆盖什么

- **没有调用大模型**。初始意图和修复选择都是脚本固定的，只是在模仿模型；真实模型的接入见 [Agent 工具指南](../../docs/guides/agent-tools.zh-CN.md) 和 [修复循环指南](../../docs/guides/agent-repair.zh-CN.md)。
- **离线模式不能证明 Stripe 的真实行为**。`fake-stripe.mjs` 只是一个本地模拟。
- 远端拒绝后修复、回执丢失后查证，见完整的 [Stripe 沙盒样例](../stripe/README.md)。
- 两条规则（同一套餐同币种、年付最多 10 个月价格）是示例业务规则，不是 Stripe 的要求。规则由接入方注册，库不内置业务政策。

## 代码

| 文件 | 作用 |
|---|---|
| [run.mjs](run.mjs) | 入口：调用方流程、输出、状态目录 |
| [rules.mjs](rules.mjs) | 两条预检规则，返回诊断和可选修复 |
| [fake-stripe.mjs](fake-stripe.mjs) | 离线模式的模拟远端 |
| [../stripe/](../stripe/) | 复用的 Schema、请求映射（adapter）和 HTTP 发送 |

`run.mjs` 从 `stagedwrite` 导入，和你在自己项目里 `npm install stagedwrite` 后的写法一样。
