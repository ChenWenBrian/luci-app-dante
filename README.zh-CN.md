# luci-app-dante

[English](README.md) · **简体中文**

[![主分支构建状态](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml) · [下载最新版本](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)

在 OpenWrt 24.10 和 25.12 的 LuCI 中管理多个 Dante SOCKS5 代理实例。每个实例可设置监听地址、出口设备和出站地址族、访问规则及可选认证，并可查看实时状态和日志。

## 安装

下载与 OpenWrt 版本匹配的软件包。简体中文包可选，版本应与主应用一致。[最新 GitHub Release](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)

OpenWrt 24.10 使用 `opkg` 安装 IPK 文件。

```sh
opkg install ./luci-app-dante_*.ipk
opkg install ./luci-i18n-dante-zh-cn_*.ipk
```

OpenWrt 25.12 使用 `apk` 安装 APK 文件。

```sh
apk add --allow-untrusted ./luci-app-dante-*.apk
apk add --allow-untrusted ./luci-i18n-dante-zh-cn-*.apk
```

应用依赖 `luci-base` 和 `sockd`。上游 `sockd` 软件包自带独立服务，使用 `/etc/init.d/sockd` 和 `/etc/sockd.conf`。如果只使用 LuCI 管理的服务，可以停止并禁用自带服务。

```sh
service sockd stop
service sockd disable
```

## 启用前

新安装默认关闭全局开关。预置实例在 IPv4 和 IPv6 上同时监听 1080 端口，接受无需认证的请求。在「服务 → Dante Socks → 信息」中启用 Dante 前，请通过 OpenWrt 防火墙把代理访问限制在可信客户端。防火墙规则由 OpenWrt 管理。SOCKS5 用户名和密码认证会在客户端与 Dante 之间明文传输密码。[RFC 1929](https://datatracker.ietf.org/doc/html/rfc1929#section-3)

## 配置

默认的 `/etc/config/dante` 包含一个实例，出口为 `wan` 接口。

```uci
config global 'global'
	option enabled '0'
	option network_retry_interval '5'
	option network_retry_count '6'
	option network_check_interval '30'

config socks 'default'
	option enabled '1'
	option bind 'any'
	option port '1080'
	option family 'any'
	option external '@wan'
```

### 实例

在「服务 → Dante Socks」中编辑实例，再点击「保存并应用」使更改生效。

- **监听地址和端口** — 选择路由器上已有的地址，或选择「不限地址」同时监听 IPv4 和 IPv6。端口范围为 1–65535。启用的实例不能使用重叠的监听地址和端口组合，包括通配地址。
- **出口设备和出站地址族** — 选择 Linux 设备，例如 `eth1.58`，或 OpenWrt 接口，例如 `@wan` 或 `@wan6`。应用将 OpenWrt 接口解析为当前三层设备。出站地址族独立于监听地址。
- **访问规则** — 在「高级设置」中，将 `client pass` 和 `socks pass` 的来源和目标设置为 IP 地址、CIDR 网段或 `0/0`。四个字段均默认为 `0/0`，同时匹配 IPv4 和 IPv6。
- **名称** — 显示名称可以重复。留空时会根据监听地址、端口和出站地址族生成 `1080`、`5104.ipv4` 或 `[2001:db8::1]:5106.ipv6` 这样的显示名称。应用使用 `sockd -V` 校验生成的配置，并保存在 `/var/run/luci-app-dante/`，例如 `sockd-1080.conf` 或 `sockd-192.168.1.1-1080-ipv6.conf`。

### 网络恢复

在「全局设置」中调整以下参数，保存并应用后生效。已有配置缺少参数时使用默认值。

| 设置项 | UCI 选项 | 默认值 | 范围 |
| --- | --- | --- | --- |
| 快速重试间隔 | `network_retry_interval` | 5 秒 | 1–300 秒 |
| 快速重试次数 | `network_retry_count` | 6 次 | 0–60 次 |
| 兜底检查间隔 | `network_check_interval` | 30 秒 | 1–3600 秒 |

共享监控任务会在收到接口事件后和定时检查时检测网络。出口设备、所选地址族的地址或指定监听地址暂不可用时，实例显示「等待网络」。快速重试结束后按兜底间隔检查。次数设为 `0` 时跳过快速重试，仍响应接口事件并进行兜底检查。出现配置错误的实例需要修正配置，再应用或启动。

监控任务检测设备、设备标识及相关地址的变化，只更新受影响的实例。被重启实例的现有连接可能中断。手动停止的实例在网络恢复期间保持停止。如果配置了具体监听地址，实例会等待该地址恢复。

IPv6 出站仅有链路本地地址时会继续等待。可用的 ULA 能满足就绪检查。设备有多个地址时仍由 Dante 选择源地址，应用不会优先选择 GUA。[Dante FAQ](https://www.inet.no/dante/doc/faq.html)

### 账号和认证

实例默认无需认证。需要认证时，先在「账号设置」中创建一个或多个专用账号，再在实例的「高级设置」中选择「用户名和密码」，并选择允许使用的账号。UCI 使用 `option auth 'username'` 和 `list auth_user '<account>'` 保存选择。

- 用户名为 1–32 个字符，以小写字母或下划线开头，可使用小写字母、数字、下划线或连字符，且不能与路由器上已有的用户名重复。
- 新密码要求 **6–32 个可打印的 ASCII 字符**。可使用英文字母、数字、符号和普通空格。编辑时用户名只读，密码留空会保留原密码。
- 描述选填。单行最多 240 个 UTF-8 字节，不能包含 ASCII 控制字符。描述显示在账号列表中，存放在 `/etc/dante/accounts/`，该目录已加入 OpenWrt sysupgrade 的备份列表。
- 受管账号使用 `dante` 主组，并带有应用的归属标记。专用账号没有可登录的 Shell、独立主目录或 LuCI 登录项。Dante 通过系统 shadow 数据库验证密码。

账号操作即时生效。删除前，请先从使用该账号的实例中移除它，再应用更改。创建、删除和改密需要可选的 `shadow-useradd`、`shadow-userdel` 和 `shadow-chpasswd`，首次创建 `dante` 组还需要 `shadow-groupadd`。缺少工具时，「账号设置」会列出所缺的包，并提供预填过滤条件的「软件包」页面入口。已有账号仍可认证，描述仍可编辑。

### 升级

软件包升级会保留 `/etc/config/dante`。新版默认模板有差异时，安装程序会将模板写入 `/etc/config/dante.original` 供比较。软件包管理 `/etc/init.d/dante`。如果已有自定义的同名脚本，请在安装前备份。

使用旧版系统账号、由 1.1.0 或 1.1.1 创建的测试账号，或继承旧版用户名认证的实例，需要在「高级设置」中明确选择一种方式。选用当前受管账号或明确切换到「无需认证」，再应用更改。在此之前，实例会保持停止。

## 服务管理

「信息」显示应用版本、全局开关和运行最久的代理实例的时长。其按钮使用已应用的配置启动、停止或重启服务。「状态」列显示运行中实例的 PID，并提供单个实例的控制按钮，也可在等待网络时停止该实例。启动实例要求全局开关和该实例的开关都已启用。按钮保留已保存的启用设置。单个实例手动停止后，会保持停止，直到再次手动启动或重启路由器。

```sh
service dante start
service dante stop
service dante restart
service dante reload
service dante set_instance start default
service dante set_instance stop default
```

控制其他实例时，把 `default` 换成对应的 UCI 段 ID。在 procd 列表中，`.network` 是共享监控任务。可通过「日志」标签或以下命令查看服务状态。

```sh
ubus call service list '{"name":"dante"}'
sh /usr/libexec/dante-info.sh network
sh /usr/libexec/dante-log.sh
```

## 排查问题

- **等待网络** — 把鼠标移到状态上查看原因。逻辑接口可通过 `ubus call network.interface.wan6 status` 检查。Linux 设备可通过 `ip address show dev eth0` 检查。请替换为实际接口或设备名。
- **配置错误或反复退出** — 在「日志」中查看受影响的实例及 Dante 的校验信息。缺少 `/usr/sbin/sockd` 时，检查是否已安装 `sockd`。生成的配置当前将非特权 UID 设为 0，所以相关警告可能与另一个地址绑定错误同时出现。
- **IPv6 的 SOCKS5 应答码为 3** — 表示网络不可达。检查到目标的 IPv6 路由，并核对 Dante 所选源地址能否访问目标。[RFC 1928](https://datatracker.ietf.org/doc/html/rfc1928#section-6)
- **缺少账号工具** — 从「账号设置」打开「软件包」，必要时更新软件源列表，然后从固件的软件源安装列出的包。回到「账号设置」点击「刷新」。
- **升级后仍显示旧页面或菜单缺失** — 从「服务 → Dante Socks」重新打开。菜单使用带版本号的 JavaScript 文件名。菜单仍然缺失时，重新加载 `rpcd` 和 `uhttpd`，再刷新浏览器。

```sh
service rpcd reload
service uhttpd reload
```

## 构建与发布

对 `main` 的相关改动、拉取请求和手动运行都会触发构建工作流。`main` 上两个经过校验的 OpenWrt SDK 构建均通过后，工作流会发布主应用和配套的简体中文包。各 SDK 的构建包和日志会在 Actions 中保留 14 天。[构建工作流](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml) · [GitHub Releases](https://github.com/ChenWenBrian/luci-app-dante/releases)

`Makefile` 中的三段式版本号决定两个软件包的版本和发布标签，例如 `v1.3.0`。修复递增第三段，新功能递增第二段，大版本递增第一段。重复构建同一版本会保留已经发布的 Release。

### 用 OpenWrt SDK 构建

在 Linux 文件系统中解压一份 x86_64 SDK。将 `repo` 设为此仓库检出的绝对路径，然后在 SDK 目录下运行以下命令。

```sh
mkdir -p ../packages
bash "$repo/.github/scripts/build-package.sh" openwrt-24.10 "$(realpath ../packages)"
```

使用 25.12 的 SDK 时，将参数改为 `openwrt-25.12`。脚本会配置 SDK，并把主应用和中文包写入输出目录。运行行为请在目标路由器上验证。

## 许可证

GPL-2.0-only
