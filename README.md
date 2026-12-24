# BiliBlocker

[![CI](https://github.com/ConspiracyThorist/biliblocker/actions/workflows/ci.yml/badge.svg)](https://github.com/ConspiracyThorist/biliblocker/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ConspiracyThorist/biliblocker)](https://github.com/ConspiracyThorist/biliblocker/releases)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Greasy Fork](https://img.shields.io/badge/Greasy%20Fork-安装-fb7299)](https://greasyfork.org/scripts/606704)

**B 站推荐流屏蔽器。** 在推荐数据抵达页面之前把它删掉——不是事后遮住，所以没有留白、没有闪烁。
两件事同时做：**拦截搬运知乎热榜的视频**，以及**按你自己的规则过滤推荐流与评论区**。

> **当前版本状态（2026-12-24 起）**：暂时只维护油猴脚本版本；Chrome 扩展版暂停开发与发布，
> 扩展源码仍保留在仓库中。

提供油猴脚本版本（Chrome 扩展壳暂未更新），共用同一套内核（`src/core/`）。

## 界面

![概览](assets/shots/panel-overview.png)
![规则](assets/shots/panel-rules.png)
![设置](assets/shots/panel-settings.png)

## 能做什么

- **知乎搬运拦截**：同步知乎热榜题库（当前 600+ 条，每天增量），按标题归一后做 bigram 相似度匹配，命中即从 feed JSON 里摘掉
- **规则过滤**：关键词（支持 `/正则/` 与 `title:` / `up:` / `part:` 作用域）、UP 名、UID、BV 号、分区、视频标签、播放/点赞/时长阈值、营销号低赞率、广告卡、漫画推荐卡、番剧/国创卡、专栏/课程/活动等推广位、直播卡
- **反绕过模糊匹配**：忽略空格、标点等分隔符后再匹配（可在规则页关闭）
- **评论区过滤**：关键词、昵称、等级、默认头像、AI 总结机器人、带货导流、纯表情、纯 @；命中折叠成可展开的灰条
- **评论区大图预加载**：图片滚进视口就缓存原图，点开不再转圈
- **白名单优先**：标题 / UP / 分区 / UID 命中白名单永不屏蔽
- **一次点击**：卡片上「不看这个」（按 BV 只隐藏当前视频）与「屏蔽此 UP」、播放页「屏蔽此 UP」、记录里「放行」
- **UP 库管理**：规则页列出自动发现与手动拉黑的条目，可单条移除
- **共用内核**：油猴壳与保留的扩展壳共用面板、规则、存储层

> **作用范围**：视频屏蔽（规则 / 搬运 / 角标 / 标签 / 悬停按钮）默认**只在首页推荐流**运行，
> 不会给搜索、空间、热门、播放页的相关推荐增加扫描开销；评论区过滤只在播放页安装。
> 其它页面仍保留右下角悬浮窗，用于查看统计与改配置。

## 安装

### 油猴（Tampermonkey，当前唯一发布形态）

前置：浏览器装好 **Tampermonkey**（或 Violentmonkey）。Chrome / Edge 需要在 `chrome://extensions`
打开「开发者模式」，并允许用户脚本运行，否则脚本不会执行。

**推荐**：从 Greasy Fork 安装 —— <https://greasyfork.org/scripts/606704>

也可以直接用仓库里的文件：

1. 打开 [BiliBlocker.user.js](./BiliBlocker.user.js)（压缩版，直接安装）
2. Tampermonkey 会弹出安装页；或把它拖进浏览器窗口
3. 刷新 B 站，右下角出现胶囊

> 脚本市场（Greasy Fork）要求源码可读，仓库里另有一份未压缩的
> [BiliBlocker.greasyfork.user.js](./BiliBlocker.greasyfork.user.js)，那份就是市场版，功能完全相同。

### Chrome 扩展

> 扩展版自 2026-12-24 起暂停更新与发布，以下步骤仅适用于历史 Release（v0.11.0 及以前）。

1. 下载 Release 里的 `BiliBlocker.zip` 并解压
2. 打开 `chrome://extensions`，启用「开发者模式」
3. 「加载已解压的扩展程序」，选择解压目录

> 需要 Chrome 116+（侧边栏 API 与 `world: "MAIN"` 注入）。
> **两个版本不要同时装**：会各自 hook 一遍 fetch，记录重复、开销翻倍。

## 用法

点右下角胶囊展开面板，四段：**概览 / 拦截 / 规则 / 设置**。

规则页顶部输入框会自动识别类型：

| 输入 | 落到哪 |
|---|---|
| `BV1xx411c7mD` | BV 号（屏蔽单视频） |
| `7001`（纯数字） | UID |
| `/震惊[！!]{2,}/` | 正则关键词 |
| `送十连` | 标题关键词 |
| `up:某个UP` | 只匹配 UP 名 |

**设置 → 数据 → 导入规则文件** 可以直接导入 `biliHoyoFairy` 导出的规则 JSON，也可以导回本产品导出的配置；
它里面的视频标签会落到「标签」规则；组合标签 / UP 简介依赖额外联网维度，本产品未实现，导入时会明确列出跳过项。

## 数据来源

题库与 UP 库由数据仓 [ConspiracyThorist/zhihu-bili-blocker](https://github.com/ConspiracyThorist/zhihu-bili-blocker)
的 GitHub Actions 每天更新，客户端从 CDN 拉取；本地也会按 30 天窗口累积，上限 12000 条。
视频标签按需从 B 站公开接口查询（不携带 cookie）；主接口瞬时失败时自动尝试备用接口。

## 隐私

- 题库、规则、命中记录全部存在浏览器本地，不上传
- 插件不向任何服务器上报数据；UP 库从公开的 GitHub 文件读取
- 不申请 `cookies` 权限，读不到账号信息
- 标签查询只请求 B 站公开接口，不携带 cookie

## 常见问题

**装上之后没效果？**
先确认只装了一个版本（扩展或油猴），再看面板「概览」里题库条数与累计拦截数是否在变。默认「保守」档只拦原样搬运，改写过的可能放过，可在设置里切「标准」或「激进」。

**照搬的视频被漏了？**
记录里没有就能确认没命中。优先加关键词规则（规则页顶部输入框），比调低阈值更可控。

**误拦了正常视频？**
记录里点「放行」加白名单；或把强度切回「保守」。

**两个版本能一起装吗？**
不要。它们各自 hook 一遍 `fetch`，判两次、记录重复、开销翻倍。

**题库为什么不涨？**
题库由数据仓的 Actions 每天跑一次增量：热榜约 30 条，去重后实际新增十几到二十条，所以是缓慢爬升。

## 目录结构

```
src/core/        与宿主无关的内核：归一、相似度、判定、剪枝、hook、扫描、规则、评论、面板、预加载、存储
src/extension/   Chrome MV3 壳（暂停构建与发布，源码保留）：background / content / page / popup
src/userscript/  油猴壳：同一套 core，GM_* 适配
assets/icons/    扩展与脚本图标
tools/           构建辅助
docs/            架构说明与脚本市场附加信息
```

## 参与

- 贡献流程、提交约定与行为准则见 [CONTRIBUTING.md](./CONTRIBUTING.md)
- 漏洞请走私密渠道，见 [SECURITY.md](./SECURITY.md)

## 开发

```bash
npm install
npm run build      # 只构建油猴版：两种 user.js，并同步到仓库根目录
npm run typecheck
```

架构、判定规则与性能数据见 [docs/architecture.md](./docs/architecture.md)。

## 许可证与署名

MIT，版权归 ConspiracyThorist。

移植并改写了 [biliHoyoFairy](https://github.com/gendu-amd/biliHoyoFairy)（MIT）与 bili-comment-preload
的部分代码，按 MIT 要求保留其版权声明；具体文件与改动见
[docs/architecture.md](./docs/architecture.md#移植说明)。
