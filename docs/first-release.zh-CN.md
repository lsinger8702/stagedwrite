# 开源与发布

**遵循 [项目原则](design/000-project-principles.md)，只维护 `createStagedWrite` 一套引擎。**

`stagedwrite@0.0.1` 已于 2026-12-08 发布到 npm（`npm install stagedwrite`），对应 git tag `v0.0.1`。这是实验性早期版本，1.0 之前契约可能变化。

发布前运行：

```sh
npm ci
npm test
npm run demo:html
npm run verify:package
```

构建会清理输出；包验证检查唯一引擎出口、无已删除实现、隔离安装、SQLite 重开与公开 TypeScript 声明。CI 执行当前测试、演示和打包验证。

## 发布流程

1. 递增 `package.json` 版本，完成上面的检查。
2. 在交互式终端运行 `npm publish`。账号要求 2FA；使用通行密钥/安全密钥时，npm 会给出浏览器验证链接，非交互环境只会报 `EOTP`。
3. npm 可能先走 staged publishing：新版本先进入审核区（首次发布会出现 `0.0.0-stage` 占位版本），需要时在 npmjs.com 账号设置的 **Staged Packages** 标签批准，或用 npm 11.15+ 的 `npm stage approve <stage-id>`。
4. 用 `npm view stagedwrite version dist.shasum` 确认版本和校验值，在干净目录安装并导入一次。
5. 为发布的提交打 `v<版本>` tag 并推送。

CI 目前不自动发布。以后改为自动发布时使用 npm Trusted Publishing，不要创建可绕过 2FA 的长期令牌。

不要把本地测试通过表述为真实远端联调或跨主机生产验证完成。

简历描述可以引用已实现的图式意图、三态编辑、预检诊断、单 Run 续作、SQLite 与租约故障测试；update、drift、rollback 和生产效果留到实际完成后再写。
