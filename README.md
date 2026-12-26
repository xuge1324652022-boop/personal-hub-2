# Personal Hub

**Windows x64 个人工作台 · v1.1.1**　[MIT](LICENSE) · [下载正式版](https://github.com/xuge1324652022-boop/personal-hub-2/releases/tag/v1.1.1)

在一个桌面应用里管理日程、任务、个人记录和 AI 对话。首次使用可以从空白工作台开始。公开发行版不附带开发者账号、课表、个人作品集、旅行记录或云端密钥。

## v1.1.1 更新

- MiniMax Token 每天首次同步时核对完整历史，点击「同步 Token」也能补查旧记录。积分仍从本机缓存读取，缺少最新积分时请在 MiniMax 打开「积分明细」。
- 同步平台积分时并行刷新 Qoder 和扫描本机记录。额度失效后保留历史用量，隐藏旧余额。
- 精简用量卡片，按需展开各工具状态。后台同步时点击手动同步会排队执行。

## 功能

- **工作台与日程**　查看日历和项目，导入自己的课表图片或 CSV，管理待办和完成状态。
- **AI 助手**　管理对话，使用办公和健康相关技能。调用模型需自行配置服务，部分请求会将所选内容发往模型提供商。
- **个人记录**　管理健康与运动、游戏时长、旅行足迹、个人资料及密码库。
- **同步与自动化**　支持配置兼容的 Supabase 服务和定时简报。第三方平台需分别授权，部分功能需要用户自行配置 API 密钥。

## 安装

从 [GitHub Releases](https://github.com/xuge1324652022-boop/personal-hub-2/releases/tag/v1.1.1) 下载 Windows x64 安装程序。已有用户请先备份本地数据。安装包不包含个人记录，升级不会主动清空同一应用标识下已有的数据。

v1.1.1 使用项目自签证书。Edge 可能因下载记录较少而提示“不常下载”。该提示不能单独判断文件是否安全。请保留 SmartScreen 防护，无需安装根证书。若浏览器明确报毒或文件校验不符，请停止安装。

已下载文件可在所在目录打开 PowerShell，执行以下命令。输出应与下方 SHA-256 完全一致。校验一致仅说明文件与发布版本相同。

```powershell
Get-FileHash .\Personal-Hub-1.1.1-Windows-x64-Signed-Setup.exe -Algorithm SHA256
```

`8C59F5887346E7AEB090B72AB3BFE1823E068E3840C553629A557E900A74662B`

[微软 SmartScreen 信誉说明](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

## 从源码构建

Windows 环境需要 Git、Node.js 24、Rust stable MSVC、Visual Studio C++ 生成工具和 WebView2。请在仓库根目录执行。

```powershell
npm ci
npm run lint
npm test
$env:RUSTFLAGS = "--remap-path-prefix=$HOME=/build"
npm run tauri -- build --bundles nsis --ci
```

构建结果位于 `apps/desktop/src-tauri/target/release/bundle/nsis`。可选云服务使用根目录 .env.example 中的客户端配置。切勿把服务端密钥编入桌面应用。云端代码见 [supabase](supabase)，自建服务说明见 [部署指南](deploy/cloud/README.md)。

## 项目与撰稿

**[xuge1324652022-boop](https://github.com/xuge1324652022-boop)** 负责产品设计、项目开发与主笔。

**AI 协作撰稿与开发** · ChatGPT（OpenAI Codex）、DeepSeek、Google Antigravity

## 许可

项目原创代码采用 [MIT License](LICENSE)。第三方依赖、商标、图标及技能保留各自的许可与权利。参见 [第三方许可](docs/third-party)、[技能声明](apps/desktop/public/agent-skill-notices.txt) 和 [技能来源](agent-skills/sources.lock.json)。
