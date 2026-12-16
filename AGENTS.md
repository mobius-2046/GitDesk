# GitDesk 项目约束

- **本地发布产物只保留最新版本**：`apps/desktop/release/` 中只保留当前版本对应的 `GitDesk-Setup-<version>.exe`、`GitDesk-Portable-<version>.exe` 及其 `.blockmap`；发布新版本后删除旧版本安装包。
- **GitHub 旧版本不删除**：GitHub 上的历史 Release 与附件保留，用于发布历史与下载链接，不随本地清理一起删除。
