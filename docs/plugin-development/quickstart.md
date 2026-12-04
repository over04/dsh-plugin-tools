# 创建插件

[从模板创建](../../README.md#创建插件) · [DSH 官方打包与安装](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md)

已有索引时运行 `dsh-plugin-tools init plugin`。[内置模板](../../templates/plugin/)提供宿主和 Web 两套入口；下例只加载宿主入口。

## 仅宿主入口

`package.json`：

```json
{
  "name": "dsh-example",
  "version": "0.0.1",
  "type": "module",
  "exports": { ".": "./lib/index.js" },
  "scripts": { "typecheck": "tsc --noEmit", "build": "tsc" },
  "devDependencies": { "typescript": "5.9.3" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "engines": { "dsh": "0.2.2-rc.5 || 0.2.3-alpha.3" }
}
```

`tsconfig.json`：

```json
{
  "compilerOptions": {
    "target": "ES2022", "module": "NodeNext", "rootDir": "src",
    "outDir": "lib", "strict": true, "noEmitOnError": true
  },
  "include": ["src/**/*.ts"]
}
```

`cordis.patch.yml`：

```yaml
- insert:
    - id: dsh-example
      name: dsh-example
```

`src/index.ts`：

```ts
export const name = "dsh-example"
export function apply(): void {
  console.log("[dsh-example] loaded")
}
```

在插件目录执行 `npm install && npm run build`，提交锁文件和 `lib/`。然后按[共享测试台](compatibility.md)安装并启动验证。
