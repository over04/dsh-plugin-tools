# DSH 插件工具

## 安装

需要 Node.js 24+。

```sh
npm install -g git+https://github.com/over04/dsh-plugin-tools.git
dsh-plugin-tools --version
```

从本地源码安装：在工具仓库运行 `npm ci`、`npm pack`，再用 `npm install -g` 安装打包命令输出的 `.tgz` 文件。

`--version` 和 `-v` 显示版本号和构建标识。`+g` 后是构建时的 Git 提交号，`.dirty` 表示包含未提交改动。工作区有改动或构建时没有 Git 信息时，末尾附带工具代码的内容摘要。

## 创建插件

```sh
dsh-plugin-tools init plugin --out ./local-tools --name dsh-example-tools \
  --repository MY_ORG/tools-source --index MY_ORG/catalog --dsh ">=0.2.2-rc.5 <0.3.0-0"
```

[开发规范](docs/plugin-development.md) · [本机共享测试台](docs/plugin-development/compatibility.md) · [自建索引](https://github.com/over04/plugin-index/blob/main/docs/self-host.md)
