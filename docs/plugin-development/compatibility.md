# 兼容性测试

## 项目配置

- `engines.dsh`：只填单个版本或一个连续区间。扩大支持范围时移动边界，例如 `>=0.2.2-rc.5 <=0.3.0-rc.4`，包含中间的 alpha、rc 版本。不要用 `||` 拼接测试端点。同步更新锁文件，用 `dsh-plugin-tools compat badge` 生成 README 徽章。
- `dshTest.webVersions`：Web／CLI 两端的精确版本。未设置时，从 npm 已发布的版本中取两端。
- `dshTest.desktopVersions`：Desktop 两端的精确版本，须登记[安装包校验值](../../.github/actions/setup-dsh-desktop/releases.json)。
- `dshTest.targets`：发布时运行的平台。支持五个单项及 `web`、`desktop`、`all`，组合自动去重。

## 命令

```sh
dsh-plugin-tools compat run                        # 测试已构建的工作树
dsh-plugin-tools compat run --versions 0.2.2-rc.5  # 只测指定版本
dsh-plugin-tools compat doctor                     # 查看共享运行时
dsh-plugin-tools compat report 路径/matrix.jsonl     # 输出 Markdown 表格
```

运行时目录：Linux / macOS `~/.dsh-plugin-tools`，Windows `%LOCALAPPDATA%\DSHPluginTools`。结果在 `results/`。

推 `dev` 不跑测试。发 alpha、rc 或正式版时，按平台和版本跑专项；没有 Web 专项的插件在 Linux 跑安装、启动和卸载检查。
