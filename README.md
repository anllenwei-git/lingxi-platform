# 灵犀测（lingxi-platform）

> 最小可验证、过程可信的 AI Web UI 自动化测试平台：真实页面扫描 → AI 生成用例 → 可执行编排 → 录制基线 → 回放自愈 → 每步证据链。

## 核心设计

- **意图与实现分离**：人维护中文步骤意图（action / target / value / intent），机器维护执行层（真实定位器、基线、截图、自愈候选），不用直接面对脚本。
- **同源语义表**：`engine/actions.js` 的 `code()`（编排展示）与 `run()`（真实执行）共用一份定义，杜绝“展示的脚本”和“真正跑的动作”不一致。
- **扫描后自动探索**：登录成功后若未配置 `probe` 探测路径，扫描器会自动点开侧边栏/导航菜单（Element Plus / Ant Design / `nav a` / 子菜单先展开再进入）逐页访问，**每页保存独立元素快照**（默认最多 20 页，自动跳过删除/退出等破坏性入口，同一路径只取一次），每页留存 `screenshots/scan-page-NN.png`。可在目标配置里用 `"explore": { "enabled": true, "maxPages": 20 }` 调整；配置了 `probe` 时需显式 `enabled: true` 才叠加自动探索。
- **语义化扫描**：`engine/locator.js` 过滤 `<col>` / SVG / 动态 `el-id-*` / 顶栏用户菜单等噪音；为输入框关联 `label + 必填` 生成语义定位器，采集标题、表头列名、标签页、空状态文案（target 带前缀：`标题:xxx` / `表头:xxx` / `标签页:xxx` / `文本:xxx`，与同名输入框区分且适合断言），并跳过统计数字等动态值。
- **安全弹窗采集**：`engine/scanner.js` 在每页从当前页快照里找「新建/新增/添加/创建」类按钮点开弹窗，抓取弹窗内字段（label/必填/占位）后关闭，不提交；弹窗元素标记 `弹窗` 供 AI 先点打开按钮再操作。
- **按页分批 + 覆盖补生成**：`engine/ai.js` 将页面按预算分批并发调用 LLM（每页 1~2 条：有输入/弹窗的页出主流程 + 校验各 1 条），每条带 `page` 字段；生成后校验每页覆盖，漏页/缺条数自动定向补生成（最多 2 轮），并对 LLM 返回的 JSON 做宽松修复（裸换行、中文引号、尾随逗号）。
- **真实元素来源**：`engine/scanner.js` 打开真实站点登录并沿探测路径走业务流，抓取多页面 DOM，按 `data-testid > data-test > aria-label > name > placeholder > id` 生成带评分的定位器候选。登录步骤 target 与页面不匹配时，按登录表单语义自动识别账号框 / 密码框 / 登录按钮兜底（需已配置账号密码）。
- **通用定位 + 自愈降级**：`engine/locator.js` 为每步生成多候选，主定位失效时自动降级命中并记录 `healed`；`css=...` / `xpath=...` 可直接作为 target 兜底。assert 步骤在多个同名 target 中按期望文案选中正确元素（例如商品列表里的多个 `inventory-item-name`）。
- **前置登录兜底**：配置的登录步骤在当前站点失效时，执行器按登录表单语义自动识别账号框 / 密码框 / 登录按钮重试；账密按目标 URL 分别存到本地配置的 `login.byTarget`，在 SauceDemo 与本地平台之间切换不会串号。
- **证据链基线**：每步记录 action / target / value / intent / 执行代码 / 元素文本 / 操作后页面文本 / 截图 / 主定位器 / 候选定位器；用例步骤一旦修改，旧基线自动失效并重录。
- **有头回放**：默认打开可见 Chrome 逐步操作并截图，失败自动回退无头；截图可在页面点击放大。
- **四种录入方式**：真实扫描生成、AI 生成（LLM，可切演示模式启发式生成）、手动录制、页面元素拾取器（先导航到深层页面再点选）。

## 快速开始

前置：Node.js ≥ 18、本机已安装 Chrome（默认路径 `C:/Program Files/Google/Chrome/Application/chrome.exe`，不同环境请改 `engine/runner.js` 等处的 `CHROME` 常量）。

```bash
cd lingxi_platform
npm install
npm start          # 启动后访问 http://127.0.0.1:3100
```

- 默认目标为内置 Demo 云商城，可在页面配置里切换到真实站点（当前示例为 SauceDemo）。
- 模型配置：页面顶部填写 baseUrl / apiKey / model，保存后写入本地 `model_config.json`（已在 `.gitignore` 中忽略，**不会入库**）；参考 `model_config.example.json`。
- 登录账密：`target_config.json` 只保留登录步骤结构、`username` / `password` 的 `value` 留空。真实账密写到本地 `target_config.local.json`（已忽略）：
  ```json
  { "login": { "creds": { "username": "你的账号", "password": "你的密码" } } }
  ```
  也可用环境变量 `LX_LOGIN_USER` / `LX_LOGIN_PASS` 覆盖（优先级更高）。页面保存目标配置时也会自动把账密抽到本地文件，并按目标 URL 存到 `login.byTarget`（例：`"https://www.saucedemo.com": { "username": "standard_user", "password": "secret_sauce" }`），切换站点不会串号。
- 不想调用大模型时，生成步骤可选“演示模式”，会基于真实扫描结果启发式构造用例。

## 使用流程

1. 配置目标站点与模型（或保持内置 Demo）。
2. 「真实扫描」获取页面元素与截图；「AI 生成」产出用例；或在页面上「手动录制」真实操作；或用编辑器「新建用例」。
3. 「用例编排」查看每步意图与执行层代码，行内修改步骤会实时重编译；编辑器内 `⌖` 可在真实页面拾取 target（默认浏览导航，点顶部「开始拾取」后点选）。
4. 「录制执行」写入基线，「回放」验证缓存命中与自愈；右侧证据链展示每步截图、元素文本、定位器与降级情况。

## 目录结构

```text
lingxi_platform/
├─ server.js              # 零框架 Node http 服务（端口 3100）+ 全部 API
├─ static/index.html      # 高保真单页前端（配置 / 扫描 / 编排 / 执行 / 证据链 / 编辑器）
├─ engine/
│  ├─ scanner.js          # 真实页面扫描（登录 + 探测路径 + 多页面 DOM）
│  ├─ ai.js               # 模型配置、AI 生成用例、演示模式、target 校验
│  ├─ locator.js          # 通用定位器：属性扫描 / 候选生成 / 自愈解析
│  ├─ actions.js          # 同源动作语义表（展示代码 = 执行动作）
│  ├─ runner.js           # 编译、录制执行、回放、基线、截图证据链
│  ├─ recorder.js         # 手动录制器（有头 Chrome + 注入监听）
│  ├─ picker.js           # 页面元素拾取器（先导航再拾取）
│  └─ target.js           # 目标站点配置读写
├─ target_config.json     # 目标站点：Demo / 真实站点、登录步骤（账密留空）、探测路径
├─ demo_site/index.html   # 内置云商城 Demo 站点
└─ model_config.example.json
```

## 脱敏说明

- 已从仓库剔除：模型 API Key（`model_config.json`）、登录账密（`target_config.local.json`）、运行产物（`baseline.json`、`screenshots/`）、`node_modules/`。
- 仓库内 `model_config.example.json` 的 `apiKey` 为空；`target_config.json` 的登录账密为空，仅保留步骤结构。

## 主要接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查与当前目标 |
| GET/POST | `/api/config` | 模型配置读写 |
| GET/POST | `/api/target` | 目标站点配置读写 |
| POST | `/api/scan` | 真实页面扫描 |
| POST | `/api/generate` | 生成用例并编译 |
| GET | `/api/compile` | 查看当前执行层编译结果 |
| GET/POST | `/api/cases` | 用例读写（保存后自动重编译） |
| POST | `/api/record/start\|stop`、GET `/api/record/status` | 手动录制 |
| POST | `/api/pick/start\|stop`、GET `/api/pick/status` | 元素拾取 |
| POST | `/api/run` | 执行 / 回放（`record` / `replay`） |
| GET | `/api/baseline` | 查看证据基线 |
| POST | `/api/reset` | 重置会话与基线 |

## 说明

- 仅用于授权范围内的测试验证；SauceDemo 为公开练习站点，账号为其公开测试账号。
- 本项目为可落地的 P0 验证平台，非生产级测试管理系统。
