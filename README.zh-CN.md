# luci-app-dante

[English](README.md) · **简体中文**

[![主分支构建状态](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml) · [下载最新版本](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)

在 OpenWrt 的 LuCI 中管理多个 Dante SOCKS 代理实例。

## 功能

- 支持 OpenWrt 24.10 和 25.12。
- 在同一个列表中新建、编辑和删除实例，并查看实时运行状态。
- 每个实例可设置监听地址、端口、出站地址族、出口设备和访问规则。
- 使用 UCI 保存设置，自动生成 Dante 配置，通过 procd 管理独立实例和自动重启。
- 提供运行日志和可选的简体中文语言包。

## 启用前

新安装默认关闭全局开关。预置实例监听所有 IPv4 和 IPv6 地址，无需认证。启用前，请通过
OpenWrt 防火墙把代理访问限制在可信的局域网。SOCKS5 用户名和密码在客户端与 Dante 之间明文传输，
建议为代理使用专用的路由器系统账号。

## 配置

配置保存在 `/etc/config/dante`。新安装预置一个 1080 端口实例，出口为 OpenWrt 的 `wan` 接口。

```uci
config global 'global'
	option enabled '0'
	option auth 'none'

config socks 'default'
	option enabled '1'
	option bind 'any'
	option port '1080'
	option family 'any'
	option external '@wan'
```

在 **服务 → Dante Socks** 中选择具体设备上的监听地址，或选择「不限地址」同时监听
IPv4 和 IPv6。出站地址族只限制 Dante 可连接的目标地址。出口可填写 Linux 设备
（如 `eth1.58`），也可选择 OpenWrt 接口（如 `@wan`），后者会解析到当前三层设备。

在「高级设置」中用 IP 地址、CIDR 网段或 `0/0` 填写 `client pass` 和 `socks pass`
的来源和目标。默认 `0/0` 同时匹配 IPv4 和 IPv6。

「全局设置」提供默认认证方式。每个实例可在「高级设置」中继承全局策略，或单独选用自己的认证方式。
选择「用户名和密码」后，至少填写一个允许登录的 OpenWrt 系统用户名。Dante 使用路由器系统账号的密码验证，
UCI 只保存 `option auth 'username'` 和 `list auth_user '<账号>'`。

生成的配置由 `sockd -V` 校验并保存在 `/var/run/luci-app-dante/`。文件名包含端口，并省略
不限的地址和出站地址族，例如 `sockd-1080.conf` 和 `sockd-192.168.1.1-1080-ipv6.conf`。
名称留空时会生成 `1080`、`5104.ipv4` 或 `[2001:db8::1]:5106.ipv6` 这样的显示名称。
启用的实例之间会检查监听地址和端口是否重叠。

如果已有自定义的 `/etc/init.d/dante`，安装前请先备份，因为该路径由此软件包管理。

## 构建与发布

对 `main` 的相关改动、拉取请求和手动运行都会触发
[构建工作流](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml)。
`main` 上的两个 SDK 都构建成功后，工作流会把包上传到
[GitHub Releases](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)。
发布标签由包版本和工作流运行号组成，例如 `v1.0.0-r3-build.42`。

每个 Release 包含主包和配套的简体中文语言包，两者共用 `Makefile` 中的版本号和包修订号。
OpenWrt 24.10 下载 `.ipk`，OpenWrt 25.12 下载 `.apk`。

Actions 的 Artifacts 保留各 SDK 的构建包和日志 14 天。工作流使用经过校验的官方 SDK 验证打包，
运行情况请在目标路由器上验证。

### 用 OpenWrt SDK 在本地构建

在 Linux 文件系统中解压对应版本的 x86_64 SDK，在 SDK 目录下运行以下命令。`repo` 是此仓库检出的绝对路径。

```sh
mkdir -p ../packages
bash "$repo/.github/scripts/build-package.sh" openwrt-24.10 "$(realpath ../packages)"
```

使用 OpenWrt 25.12 的 SDK 时，将参数换成 `openwrt-25.12`。安装后的 Dante 程序路径为 `/usr/sbin/sockd`。

## 安装

从[最新发布](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)下载对应版本的包。

OpenWrt 24.10 使用 `opkg` 安装。

```sh
opkg install ./luci-app-dante_*.ipk
opkg install ./luci-i18n-dante-zh-cn_*.ipk
```

OpenWrt 25.12 使用 `apk` 安装。

```sh
apk add --allow-untrusted ./luci-app-dante-*.apk
apk add --allow-untrusted ./luci-i18n-dante-zh-cn-*.apk
```

简体中文语言包可选。安装后进入 **服务 → Dante Socks**，确认出口设备和访问规则，打开全局开关，再保存并应用。

OpenWrt 自带的 `sockd` 服务使用 `/etc/init.d/sockd` 和 `/etc/sockd.conf`。若只需要通过 LuCI 管理实例，可以关闭自带服务。

```sh
service sockd stop
service sockd disable
```

## 服务管理

「信息」标签显示应用版本、启用开关和运行最久的实例的时长。启动、停止和重启按钮使用已应用的配置。
在同一页面的「日志」标签可以查看近期的 Dante 日志。

在实例的「状态」列点击「启动」或「停止」即可单独控制进程。按钮只改变运行状态，保留已保存的启用设置。
手动停止会保持到再次启动该实例或重启路由器。启动要求全局开关和该实例的开关都已启用。

```sh
service dante start
service dante stop
service dante restart
service dante reload
```

procd 使用 UCI 段 ID 标识每个实例。可通过以下命令查看实例、监听端口和日志。

```sh
ubus call service list '{"name":"dante"}'
pgrep -a sockd
ss -lntp | grep -E ':1080\b'
sh /usr/libexec/dante-log.sh
```

## 排查问题

- 找不到 `/usr/sbin/sockd` 时，检查 OpenWrt 的 `sockd` 软件包是否已安装。
- 实例反复退出或配置被拒绝时，在「日志」页查看错误，并核对出口设备及相应地址族。
- 升级后仍显示旧的 IPv4／IPv6 固定面板时，可按 Ctrl+F5 强制刷新 LuCI，或使用无痕窗口打开。`1.0.0-r4` 已更换实例列表的脚本路径，避免加载旧缓存。
- 出口设备有多个 IPv6 地址时，Dante 可能选中不可用的 ULA，导致 SOCKS5 错误 3。自动选择 GUA 留待后续实现。
- 升级后找不到 LuCI 菜单时，运行 `service rpcd reload` 和 `service uhttpd reload`，然后刷新页面。

## 许可证

GPL-2.0-only
