# DSH 插件开发规范

- 运行代码改动进 `dev`；正式发布须获得批准。只改文档或测试时不改版本。
- 改界面时验证桌面端和移动端，记录真实客户端或模拟环境。
- `AGENTS.md` 链接到 `.agents/workflow.md`；插件实现和专项测试放在 `.agents/development.md`。README 写安装与用法，`docs/compatibility.md` 只放表格。

| 任务 | 文档 |
| --- | --- |
| 新建插件或索引 | [快速入门](plugin-development/quickstart.md) · [自建索引](https://github.com/over04/plugin-index/blob/main/docs/self-host.md) |
| 类型、目录与宿主接入 | [实现与接入](plugin-development/implementation.md) |
| 指定版本或平台实测 | [兼容性测试](plugin-development/compatibility.md) |
| 安装说明与截图 | [README 维护规则](readme-maintenance.md) |
| 发布与登记 | [发布与索引](https://github.com/over04/plugin-index/blob/main/docs/plugin-development/publishing.md) |

[DSH 官方开发入门](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/index.zh.md) · [插件市场与索引](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.md)
