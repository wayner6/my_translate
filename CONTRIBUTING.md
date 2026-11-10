# 二次开发

项目使用原生 JavaScript 和 Node.js 构建脚本，无需打包框架。安装到浏览器的仍是一个翻译脚本和一个独立导出脚本。

## 目录

```text
src/
├── translation-state.js    原文记录及导出时的临时还原
├── site-kit.js             站点共用的翻译引擎：遍历、匹配和动态监听
├── sites.json              站点清单、名称和 @match 范围
├── sites/
│   ├── netcup.js           netcup 的范围、词库和规则
│   └── greencloud.js       GreenCloud 的范围、词库和规则
└── exporter.js             导出器源码、独立版本及权限元数据
scripts/
├── build.cjs               生成并检查安装文件
└── sanitize-uploads.cjs    本地样本脱敏
my_translate.user.js        生成的翻译安装文件，不直接编辑
snapshot-export.user.js     生成的导出安装文件，不直接编辑
tests/                      自动化测试
uploads/                    本地 HTML 样本，被 Git 忽略
```

遍历页面、匹配词库、处理按钮和属性、监听动态内容都由 `site-kit.js` 完成。站点文件只写自己的范围、词库和少量规则，各站点互不影响；新增网站不需要改引擎。

## 开始开发

先 Fork 仓库，在自己的 Fork 中添加日常需要的站点，无需追求覆盖所有网站。需要 Node.js 22 或更新版本。

```sh
npm ci
npm run build
npm test
```

构建仅合并站点源码、生成元数据并复制导出脚本，没有运行时外部依赖。普通用户直接安装根目录的 `.user.js`，不需要 Node.js。

## 新增站点

1. 用导出脚本的“导出当前页面”采集英文界面，样本放在 `uploads/<站点>/`。从 HTML 中的 `meta[name="snapshot-url"]` 读取网址；占位符不能当作真实账号、参数值或翻译词条。不要执行样本脚本。
2. 在 `src/sites/<id>.js` 写站点配置：使用独立 IIFE，先检查 `location.origin`（以及必要的路径），再调用 `siteKit.start`。文件内不添加 `==UserScript==` 元数据。例如：

   ```js
   (() => {
       'use strict';
       if (location.origin !== 'https://console.example.com') return;
       const billing = location.pathname.startsWith('/billing');

       siteKit.start({
           // 允许翻译的区域；范围之外（例如其他扩展注入的界面）一律不碰。
           scope: '#header, #sidebar, #content, .modal',
           // 整块都是数据的区域：产品名、主机名、金额等。
           skipped: '.hostname, .price',
           // within 里的文字只有位于 except 中才翻译，用于表格等“数据里夹着状态和按钮”的区域。
           data: [{ within: 'tbody td', except: '.btn, .label' }],
           // 全站词库：在 scope 内的任何页面都生效。
           terms: {
               'Settings': '设置',
               'Open': '打开',
           },
           // 只在某个页面或区域才成立的译法，优先于全站词库。
           scoped: [
               { within: '.ticket-status', terms: { 'Open': '待处理' } },
               { page: billing, terms: { 'Update': '更新付款方式' } },
           ],
           // 含变量的句子：只替换固定部分。
           patterns: [
               { within: 'h1', match: /^Welcome back, (.+)$/, replace: m => `欢迎回来，${m[1]}` },
           ],
       });
   })();
   ```

   - 词条默认放进 `terms`。这样没导出过的页面只要出现词库里已有的文字，也会自动翻译，不需要再登记页面。
   - 只有在别处含义不同的短词（如 `Open`、`Update`、`Name`），或被标签拆开的半句话，才放进 `scoped`。`page` 是站点根据网址算出的布尔值，省略表示所有页面；`within` 是选择器，文字位于其中才生效。
   - `patterns` 的 `replace(match, word)` 中，`word(text)` 可以查全站词库；加上 `attribute: 'aria-label'` 则只匹配该属性。
   - 其余选项：`attributes`（要翻译的显示属性，默认 `title`、`placeholder`、`aria-label`）、`namedSubmitHints`（给具名提交按钮加中文提示）、`eligible`（选择器表达不了的规则，`element => boolean`）。
   - 脚本、样式、输入框、`textarea`、`pre`、`code`、无 `value` 的 `option`、`.notranslate` 等由引擎统一跳过，不必重复写。
3. 在 `src/sites.json` 增加站点。例如：

   ```json
   {
     "id": "example",
     "name": "Example",
     "matches": ["https://console.example.com/*"]
   }
   ```

   `id` 对应 `src/sites/example.js`，必须唯一。只申请目标站点需要的权限；网站运行时检查也必须与清单对应。
4. 在 `tests/<id>.test.cjs` 中补充合成 HTML 测试。测试通过 `fs.readFileSync` 加载根目录的构建产物，再用 jsdom 的 `runScripts: 'outside-only'` 执行翻译脚本，不运行网页自己的脚本。
5. 在 README 的网站列表中增加站点。发布翻译更新时递增 `package.json` 的版本；更新导出器时递增 `src/exporter.js` 的 `@version`。
6. 执行以下命令，并提交源码、清单、测试和重新生成的根目录脚本。

   ```sh
   npm run build
   npm test
   ```

`npm test` 会先检查产物是否与源码一致；如果提示未同步，先重新构建。`npm run build:check` 可单独检查，不修改文件。

## 给已有站点补翻译

站点接入后不需要再逐页导出。引擎会把翻译范围内、词库没有命中的界面文字记在该网站的 localStorage（键名 `my_translate:missing`，最多 500 条），导出脚本的“导出未翻译文字”把它下载成 JSON 并清空：

```json
{
  "site": "https://console.example.com",
  "missing": [
    { "text": "Upgrade Options", "kind": "text", "page": "/billing/clientarea.php?action=productdetails&id=…", "at": "#panel h3.panel-title" }
  ]
}
```

- `kind` 是 `text` 或 `placeholder`；`page` 只保留路径、参数名和简单的参数值；`at` 是所在元素及最近一个带 id 的祖先，可用来写 `within`。
- 固定文字加进 `terms`；含数字、姓名、日期的句子写成 `patterns`；整块是数据的区域加进 `skipped` 或 `data`，以后就不会再被收集。
- 需要保持原样的固定词（如产品系列名）写成译文与原文相同，例如 `'KVM VPS': 'KVM VPS'`，也不会再被收集。
- 不收集的内容：`skipped`、`data` 排除的区域，`tbody`、`option`、输入内容，超过 300 字的文字，以及含邮箱、IP 或 5 位以上数字的文字。

## 适配原则

- 只翻译已确认的固定界面文案。匹配方式是整段文字与词条完全相同，不做部分替换。
- 文章标题、广告、促销这类会更新的网站内容尽量不收；确实要收时放进带 `page` 的 `scoped`，并注明失效后可删除。
- 产品名称、配置说明、代码、用户资料、编号、IP、域名、价格、日期和工单正文保持原样。动态句子只替换固定部分，保留变量。
- 文字和属性都由引擎通过 `translationState` 修改，导出时才能恢复原文；站点文件不要直接改 DOM。状态记录只使用 WeakMap，不保存用户输入。导出器通过同步事件临时还原本项目的文案，完成或失败后立即恢复中文。
- 不使用 `innerHTML` 重建已有界面。不修改链接、表单提交参数、隐藏值或用户输入，不自动点击或提交。具名 submit 输入按钮的 `value` 会参与提交，保留其原值，可用 `title` / `aria-label` 提供中文提示。
- 译文不能与任何词条的原文相同，否则会被再次替换。
- 数据区域用 `skipped` 和 `data` 保护。Shadow DOM 和嵌入内容不处理；选择器缺乏依据时补充样本，不靠猜测。
- 导出工具适用于 HTTP/HTTPS，不代表翻译脚本也应申请所有网站权限。

## 验证

至少检查：固定文字确实翻译；产品名、配置和数据不变；链接、表单值、选中项及事件保留；动态插入后仍生效；重复执行不改变已翻译页面；其他域名不受影响；没导出过的页面只翻译词库里已有的文字，数据区域不变。

合成测试随仓库提交。本地脱敏样本可用于补充验证，但不要提交 HTML、账号信息或令牌。需要重新清理本地样本时运行 `npm run sanitize`。

DOM 测试不等于完整浏览器交互测试，实际站点还需确认排版、菜单、筛选和表单操作未受影响。

## Fork 后分发

将 `package.json` 的 `repository.url` 改为自己的 GitHub HTTPS 仓库地址，例如 `https://github.com/你的用户名/my_translate.git`。`npm run build` 会统一生成翻译脚本与导出器的主页和安装/更新地址，默认使用 `main` 分支；无需在站点源码或导出器中重复配置这些 URL。

同时将 README 中的安装链接指向自己的 Fork，再提交构建产物。这样更新仍来自自己的仓库，不会被上游覆盖。
