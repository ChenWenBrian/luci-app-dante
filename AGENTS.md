# 构建与交付

- 每次修复都递增 `Makefile` 中 `PKG_VERSION` 的第三段。
- 本地打包使用 `.github/scripts/build-package.sh`。先创建目标 SDK 对应的最终产物目录，再把该目录的绝对路径作为脚本的第二个参数，让脚本直接输出主应用和简体中文语言包。
- 每个目标版本都要交付同一次构建的 `luci-app-dante` 和 `luci-i18n-dante-zh-cn`，并在交付前核对包名和版本号。OpenWrt 24.10 使用 IPK，25.12 使用 APK。两个目标都要打包时，最终应有四个安装包，并在回复中列出四个文件。
