# 漆盘 AI 视频创作工作台

本地运行的半自动 AI 视频创作工具，将脚本、分镜、参考素材、模型生成、任务跟踪和视频交付放到同一个工作台。支持可替换的 REST API、MCP 与即梦会员 CLI 桥接，由用户确认生成与素材采用。

**技术栈：** JavaScript、Node.js、REST API、MCP、Remotion、React（视频合成）、Playwright。

## 功能

- **项目工作流：** 项目内容独立保存，API/MCP 配置与 Skill 库共用；管理脚本、分镜、阶段状态和人工审核。
- **模型与素材：** 可配置服务地址、模型和参数模板，按能力选择模型；图片与视频参考支持本地导入和项目素材选择，实际能力取决于模型及接入方式。
- **后台生成：** 展示任务状态、进度和素材标题；保存操作编号与供应商任务编号，支持继续查询、采用结果及失败恢复，不自动重发结果不明的付费请求。
- **多种适配：** 包含即梦、可灵、火山方舟、海螺、Vidu 与 ElevenLabs 相关适配代码。连接检查与真实生成分开，具体账号权限需自行配置与验证。
- **本地合成：** 使用 Remotion 按采用清单拼接画面、叠加字幕、混合配音/BGM/音效并导出 MP4；支持镜头特效、费用记录和通用素材 ZIP。
- **自动化验证：** Node.js 测试覆盖接口适配、任务恢复、项目隔离、输入校验与导出；Playwright 验证页面交互。

## 快速开始

需要 **Node.js 22 或更新版本**，推荐使用 Windows 与本机 Chrome/Edge。

```sh
git clone https://github.com/zx15186141286/qipan-ai-workbench.git
cd qipan-ai-workbench
npm ci
npm start
```

打开终端显示的地址，默认是 **http://127.0.0.1:4317**。端口占用时自动顺延，实际地址也会保存到 `workflow/.runtime.json`。

Windows 完成安装后，也可以双击 `workflow/启动工作台.cmd`。本地网页无需单独构建。未配置供应商时仍可创建项目、编辑分镜和导入素材。

### 配置生成服务

在工作台的 API/MCP 配置页新增服务，填写自己的地址、模型、鉴权信息和必要参数，再到创作模块选择配置。官方接入点列表、网站会员模型和第三方接口属于不同接入路径，不能仅凭模型同名互换权限。

本仓库不附带账号、密钥、会员登录状态、外部 MCP 服务或即梦 CLI 可执行文件。使用相应适配器时，需自行安装工具并在工作台填写本机路径。详见 [即梦会员接入](workflow/studio/JIMENG-MEMBERSHIP.md)、[即梦桥接模块](workflow/studio/integrations/jimeng/README.md) 和 [可灵接入](workflow/studio/KLING-API.md)。文档中的本机绝对路径需替换为自己的安装位置。

Skill 库支持导入和分类；内置技能索引读取上一级目录的 `.agents/skills/`。第三方 Skill 文件不随仓库发布，需自行安装或在工作台导入。选择 Skill 提供制作指导，不等于自动执行其中所有外部工具。

### 本地合成

安装 Chrome 或 Edge，选择镜头采用的素材后提交合成。默认检测 Windows 常用安装位置，其他位置可通过环境变量指定：

```powershell
$env:WORKFLOW_BROWSER_EXECUTABLE = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm start
```

生成输出保存到 `projects/<项目编号>/out/`。使用 Remotion 进行商业用途前，请核对其当前授权条款。

## 测试

在仓库根目录运行：

```sh
npm test
npm run test:ui
```

默认测试使用临时工作区、模拟接口和测试素材，不提交真实收费生成。`test:ui` 使用本机 Chrome，截图写入被忽略的 `workflow/studio/test-results/`。更多页面测试位于 `workflow/studio/test/ui-*.mjs`，可单独执行。

### 当前验证记录（2026-12-02）

纯源码副本的 `npm ci` 安装成功，73 项 Node.js 测试全部通过。本次额外页面检查尚未全部通过：`ui-references.mjs` 等待参考视频预览 metadata 时超时，原因待排查；`ui-workspace.mjs` 的导航数量断言期望 11 项，而当前界面为 12 项，测试需要同步更新。以上问题保留为后续修复项，不代表已完成所有浏览器回归或供应商实测。

## 目录

```text
workflow/studio/server.mjs       本地 HTTP 服务与项目接口
workflow/studio/lib/             供应商适配、任务、素材、合成与导出
workflow/studio/public/          网页、样式和必要界面资源
workflow/studio/integrations/    即梦会员 MCP 桥接源码
workflow/studio/render/          Remotion 合成源码生成器
workflow/studio/test/            自动化测试与模拟服务
projects/                       本机项目与素材，运行后创建，不入库
```

## 数据与范围

当前项目数据使用本地 **JSON 和文件目录**保存；仓库未实现 SQLite 测试用例管理系统，也不提供 Agent 查询测试数据库的 MCP 工具。自动化测试用于验证工作台自身行为。

源码仓库不包含个人素材、生成成片、项目记录、运行日志、密钥文件、模型账号缓存或 `node_modules`。服务默认只监听本机；这是个人本地工作台，未提供面向公网的多用户登录与权限系统。

详细操作参考 [工作台说明](workflow/studio/README.md)。第三方图标的许可证保留在 [Lucide License](workflow/studio/public/vendor/LUCIDE-LICENSE)。
