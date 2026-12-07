# 构建与交付

- 版本以 `Makefile` 中的 `PKG_VERSION` 为准。新增功能递增第二段，并将第三段归零，例如 `1.3.3` → `1.4.0`。仅修复 Bug 时递增第三段，例如 `1.4.0` → `1.4.1`。同一版本同时新增功能和修复 Bug 时，按新增功能升版。
- Dante 流量统计功能的后续修复和验收反馈调整按 Bug 修复发版，递增 `PKG_VERSION` 的第三段。
- 本地打包使用 `.github/scripts/build-package.sh`。先创建目标 SDK 对应的最终产物目录，再把该目录的绝对路径作为脚本的第二个参数，让脚本直接输出主应用和简体中文语言包。
- 每个目标版本都要交付同一次构建的 `luci-app-dante` 和 `luci-i18n-dante-zh-cn`，并在交付前核对包名和版本号。OpenWrt 24.10 使用 IPK，25.12 使用 APK。两个目标都要打包时，最终应有四个安装包，并在回复中列出四个文件。
- 交付本地 OpenWrt 25.12 测试包时，用 `OPENWRT_APK_SIGNING_KEY` 传入项目长期私钥的绝对路径。本机私钥保存在 OpenWrt-Build WSL 用户目录下的 `~/.config/luci-app-dante/signing/apk-private.pem`。复用同一把密钥，私钥留在仓库之外。交付两份通过验签的 APK 和 `luci-app-dante-apk.pem` 公钥。
