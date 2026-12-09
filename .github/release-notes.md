## Local traffic statistics / 本地流量统计

- LuCI now shows per-instance daily traffic, minute trends, and hourly or daily totals in the router's time zone. Select process-level TCP/UDP collection or client-side TCP listening-port collection. Each mode keeps its own history. [Setup and dependencies](https://github.com/ChenWenBrian/luci-app-dante/blob/main/README.md#local-traffic-statistics)
- LuCI 可查看每个实例的今日流量、分钟趋势和小时或日汇总，时间以路由器时区为准。可选择进程级 TCP/UDP 采集或仅统计客户端侧 TCP 监听端口流量，两种模式分别保存历史。[配置与依赖](https://github.com/ChenWenBrian/luci-app-dante/blob/main/README.zh-CN.md#本地流量统计)
- Traffic collection uses the Dante configuration and runs as a separately controllable child process. Enable it again after upgrading from an older traffic statistics version.
- 流量采集并入 Dante 主配置和主服务，统计子进程可单独重启或停止。从旧版流量统计升级后请重新开启。

## OpenWrt 24.10

Install the `.ipk` files. The Simplified Chinese package is optional.

使用 `.ipk` 安装，简体中文包按需安装。

## OpenWrt 25.12

### One-time installation over SSH / 一次性 SSH 安装

Copy this release's APKs to the router and run these commands from the directory containing them. This saves the initial key setup, but allows packages without a trusted signature for that command. Use it only with files you trust. Future upgrades still require SSH if you leave the key uninstalled.

将本次发布的 APK 上传到路由器，在存放这些文件的目录中运行以下命令。这样可以省去首次导入公钥的步骤，但本次命令会允许安装没有受信任签名的包，请仅用于你信任来源的文件。如果一直未导入公钥，后续升级仍需通过 SSH 执行安装命令。

```sh
apk add --allow-untrusted ./luci-app-dante-*.apk
apk add --allow-untrusted ./luci-i18n-dante-zh-cn-*.apk  # Optional / 可选
```

### Install and upgrade through LuCI / 在 LuCI 中安装和升级

For repeated testing or upgrades, download `luci-app-dante-apk.pem` from the release assets and copy it to `/etc/apk/keys/` once. Then open **System → Software → Upload Package** and upload the signed application APK, followed by the optional matching translation APK. Later uploads signed with the same key will pass signature verification without repeating the key setup. You still download and upload each update manually.

经常测试或升级时，从本页附件下载 `luci-app-dante-apk.pem`，首次复制到路由器的 `/etc/apk/keys/`。然后在 LuCI 的「系统 → 软件包 → 上传软件包」中先上传签名的主应用 APK，再按需上传同版本简体中文包。后续版本使用同一密钥签名时可以直接上传验签，无需重复导入公钥。每次升级仍需手动下载并上传新版 APK。

Replace `192.168.1.1` with your router's address. 将 `192.168.1.1` 替换为路由器地址。

```sh
scp -O luci-app-dante-apk.pem root@192.168.1.1:/etc/apk/keys/
```
