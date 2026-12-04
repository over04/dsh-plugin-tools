export {}

interface ModuleLoaderContract {
  load(module: { id: string; factory: () => { apply: () => void } }): void
}

declare global {
  interface Window { __ModuleLoader__: ModuleLoaderContract }
}

window.__ModuleLoader__.load({
  id: 'dsh-plugin-template',
  factory() {
    return {
      /** 浏览器侧入口，注入界面后调用。 */
      apply(): void {},
    }
  },
})
