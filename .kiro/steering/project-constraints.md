---
inclusion: always
---

# 项目约束

每个任务都必须遵守以下规则，完成前逐条检查。

## 1. 零依赖原生 ES Modules

- 不新增 npm `dependencies` 或 `devDependencies`（`package.json` 目前没有这两个字段），不引入打包、转译或压缩工具。
- 浏览器直接加载 `public/` 下的文件，入口为 `index.html` 中的 `<script type="module" src="./src/main.js">`。
- `public/src/` 内的模块之间用 `./x.js` 形式的相对路径导入，写全 `.js` 扩展名。测试文件用 `../public/src/x.js` 导入产品代码。

## 2. 中英文案同步

- 新增或修改的每条 UI 文案，都要同时写进 `public/src/i18n.js` 的 `TRANSLATIONS.en` 与 `TRANSLATIONS.zh`，包括嵌套的 `toasts`。带参数的提示写成函数，例如现有的 `galleryLoaded(name)`。
- 新代码通过 `main.js` 中的 `dict()` 读取当前语言的文案，不硬编码界面文字。
- `tests/engine.test.mjs`（当前第 157 行）断言 en 与 zh 的顶层键一致。`toasts` 内部的键目前没有测试覆盖，需要手动保持两边一致。

## 3. 相对路径

- `.github/workflows/pages.yml` 把 `public/` 目录部署到 GitHub Pages 的仓库子路径下，以 `/` 开头的路径会指向域名根目录，部署后失效。
- HTML、JS、CSS 中引用资源和模块时一律使用 `./` 开头的路径（现有示例：`./styles.css`、`./src/main.js`），不新增以 `/` 开头的绝对路径。
- 已有例外：`main.js` 请求 `server.mjs` 的 `/api/presets` 接口，在 Pages 上请求失败后回退到 localStorage。新代码不要沿用这种写法。

## 4. 测试约定

- 测试使用 `node:test` 与 `node:assert/strict`，文件放在 `tests/` 下，命名为 `*.test.mjs`。
- 通过 `npm test`（即 `node --test tests/*.test.mjs`）运行，Node 版本要求 ≥ 18（见 `package.json` 的 `engines`）。
- 属性测试使用手写的带种子 PRNG（如 mulberry32），不使用 fast-check 或其他属性测试库。断言失败时在消息中打印种子，便于复现。

## 5. 纯逻辑模块不访问 DOM

- `harmony.js`、`physics.js`、`serializer.js` 与待新增的 `midi.js` 不访问 `document`、`window`、`navigator`、`localStorage`、`performance` 等浏览器对象，保证可以在 Node 中直接导入。
- 这些模块只使用 ECMAScript 内置对象，以及 Node 18 与浏览器都提供的全局函数（例如 `serializer.js` 用到的 `btoa`/`atob`）。时钟之类的环境依赖以函数参数注入。
- 需要 DOM 或 Web Audio 的代码放在 `main.js`、`renderer.js`、`audio.js` 中。
