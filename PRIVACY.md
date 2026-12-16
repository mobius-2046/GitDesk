# GitDesk 隐私声明 / Privacy Policy

最后更新：2026-12-16

GitDesk 是一款在本地运行的桌面 Git 客户端。本声明说明 GitDesk 应用本身如何处理信息。

## 不收集的信息

GitDesk 不收集、不上报、不出售任何个人信息、使用统计、遥测、崩溃报告或设备标识符。应用中没有分析 SDK、广告 SDK 或自动更新检查服务。

## 本地存储的数据

- **最近打开的仓库**：仓库路径、名称与最近打开时间，保存在 Electron `userData` 目录的 `recents.json`；最多 12 条。设置了 `GITDESK_USER_DATA` 时位于该目录。
- **界面偏好**：拉取方式等设置保存在渲染进程的 `localStorage`（位于应用 `userData` 目录）。
- **Git 数据与凭据**：仓库内容、Git 配置与凭据由用户本机的 Git 管理；Git 认证使用系统 `git` 的 credential helper 或 SSH agent，GitDesk 不读取或保存密码。
- **临时文件**：Electron/Chromium 可能在系统缓存与临时目录生成运行缓存；应用卸载后可手工清理。

## 网络访问

GitDesk 不向任何网络服务上传代码、仓库内容或使用数据。除用户明确发起的 Git 操作（如 fetch、pull、push，以及打开远程相关引用时 `git` 所需的网络访问）外，应用不进行网络访问；这些操作的目标是用户仓库中配置的远程地址，由系统 `git` 执行。

本程序不会向其他网络系统传输任何信息，除非用户或安装/操作者明确要求（This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it）。

## 文件访问

GitDesk 仅操作用户选择打开的本地 Git 仓库目录及其 `.git` 目录，以及用户通过“打开文件”交给系统默认程序的路径。

## 第三方组件

应用基于 Electron 构建。Electron/Chromium 与第三方开源组件的许可信息见项目仓库及发布包。GitDesk 不启用任何自动联网或遥测功能。

## 变更与联系

本声明随版本更新。问题或隐私相关请求请通过项目仓库的 Issue 联系维护者。
