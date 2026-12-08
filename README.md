<div align="center">

# LuQi UserScripts

**让浏览器更好用，让重复操作更简单。**

陆柒的个人脚本合集 · 浏览器增强 / 效率工具 / 自动化

[![License](https://img.shields.io/badge/License-GPL--3.0-64748b?style=flat-square)](./LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Userscript-2563eb?style=flat-square)](https://www.tampermonkey.net/)
[![Issues](https://img.shields.io/github/issues/LuQiRay/Luqi-UserScripts?style=flat-square)](https://github.com/LuQiRay/Luqi-UserScripts/issues)

[脚本列表](#scripts) · [安装指南](#install) · [问题反馈](https://github.com/LuQiRay/Luqi-UserScripts/issues)

</div>

---

<a id="scripts"></a>

## 脚本列表 / Scripts

| 脚本 | 当前版本 | 功能简介 | 获取 |
| :--- | :---: | :--- | :--- |
| 搜索净化 · AC Search Modern | 1.1 | 极简搜索结果、广告过滤、域名屏蔽、链接直达 | [安装](https://raw.githubusercontent.com/LuQiRay/Luqi-UserScripts/main/AC-Search-Modern.user.js) · [源码](./AC-Search-Modern.user.js) |

> 后续新增脚本将在此统一维护。尚未发布的工具不提供安装入口。

## 搜索净化 / AC Search Modern

基于 AC 原版搜索引擎优化脚本的现代化改版，保留核心搜索增强功能，并重新设计界面与本地设置体验。

[![安装搜索净化](https://img.shields.io/badge/INSTALL-安装搜索净化-2563eb?style=for-the-badge)](https://raw.githubusercontent.com/LuQiRay/Luqi-UserScripts/main/AC-Search-Modern.user.js)

| 功能 | 说明 |
| :--- | :--- |
| 极简外观 | 圆角卡片、轻边框与舒适留白 |
| 本地设置 | 页面内打开设置面板，无需跳转外部配置网站 |
| 广告过滤 | 按搜索引擎规则处理广告结果 |
| 域名屏蔽 | 自定义域名规则，支持屏蔽及恢复 |
| 链接直达 | 尝试解析搜索结果的跳转链接 |
| 布局调整 | 原生、单列及多列布局可选 |
| 搜索增强 | 网站图标、结果编号、自动翻页及暗色模式等选项 |

主要适配 Google、Bing、百度；保留原版 DuckDuckGo、360 搜索及学术搜索等适配逻辑。不同站点、地区和页面版本可能存在兼容差异，尚未全面完成真实在线页面测试。

<a id="install"></a>

## 安装指南 / Installation

1. 安装用户脚本管理器：[Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)。
2. 点击上方安装入口，在脚本管理器中确认安装。
3. 刷新搜索页面，点击右下角「搜索净化」调整设置。
4. 如已安装原版 AC 脚本，请先备份配置，并避免同时启用两个版本。

### 更新说明

脚本的更新与下载地址均指向本仓库 main 分支。是否自动检查和安装更新取决于脚本管理器的配置。

当前仓库使用版本号 1.1。此前安装 27.20.1 或其他更高版本的用户可能无法自动识别本版为更新，请先备份设置，再按需手动安装。

## 版本记录 / Changelog

| 版本 | 内容 |
| :--- | :--- |
| 1.1 | 当前仓库发布版本，包含 Modern 界面与本地设置面板；配置 GitHub 安装及更新地址。 |
| 27.20.1 | 早期 Modern 改版：极简结果卡片、独立域名过滤、设置弹窗及若干稳定性修复。 |

## 反馈与贡献 / Feedback

遇到显示异常、过滤误判或脚本问题，欢迎提交 [Issue](https://github.com/LuQiRay/Luqi-UserScripts/issues)。建议附上浏览器、脚本管理器、脚本版本、搜索引擎及复现步骤；请勿公开 Cookie、Token、Webhook 或私人搜索记录。

## 开源声明 / License

- 搜索净化原作者：**AC**。
- 原项目：[Greasy Fork](https://greasyfork.org/zh-TW/scripts/14178) · [GitHub](https://github.com/langren1353/GM_script)。
- Modern 改版维护：[LuQiRay](https://github.com/LuQiRay)。
- 保留原版权声明及 GPL-3.0-only 许可；详见 [LICENSE](./LICENSE)。

本仓库脚本按现状提供。搜索引擎页面结构及外部依赖可能变化，使用时请留意权限和兼容性。

---

<div align="center">

**LuQi UserScripts** · Made for a cleaner browsing experience.

[返回顶部](#luqi-userscripts)

</div>
