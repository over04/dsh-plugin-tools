# 实现与接入

[开发规范](../plugin-development.md)

- 源码用 TypeScript，启用 `strict`，执行 `npm run typecheck`。分发 JavaScript 由构建生成。
- 优先使用 DSH 公开类型和接口。宿主、DOM 与第三方输入从 `unknown` 校验收窄；禁止用 `@ts-nocheck`、泛化 `any` 或无依据断言跳过校验。
- 入口负责注册和装配；适配层隔离宿主与第三方契约，记录依赖和降级行为。只在插件仓库交付改动。
- 卸载时清理监听器、计时器、样式和界面节点。扩展点不可用时保留原界面。
- Web 扩展声明 `dsh.client.platform: "web"`、导出 `./client`。Desktop 和移动端共用这个入口。
- 迁移目录时保留已发布的入口和配置，按功能验证；从实际分发 SHA 验证入口和附属资源。

```text
src/host/       宿主注册与服务
src/web/        Web 入口与宿主适配
src/features/   功能实现
src/shared/     跨模块契约
tests/         测试
scripts/       构建与校验
lib/           构建产物
```

模板用 `src/index.ts` 和 `src/client/index.ts` 作入口，按需拆目录。

[DSH 官方开发文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/index.zh.md)
