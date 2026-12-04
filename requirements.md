
# 项目名称 

luci-app-dante

> 本文记录初版双实例需求。当前配置、安装和构建发布流程见[中文 README](README.zh-CN.md)。

OpenWrt LuCI 应用，用于管理 Dante SOCKS5 多实例代理。

目标兼容：

- OpenWrt 24.10
- OpenWrt 25.x（Snapshot）
- LuCI JS 架构
- procd 服务管理


# 项目背景

需要在 OpenWrt 路由器上运行多个 Dante SOCKS5 服务：

## IPv4 SOCKS

```txt
监听端口：5104
出口接口：wan
用途：纯 IPv4 SOCKS
```

## IPv6 SOCKS

```txt
监听端口：5106
出口接口：wan.58
用途：纯 IPv6 SOCKS
```


用户通过 SOCKS5 代理访问互联网：

```txt
SOCKS 5104
    ↓
IPv4出口

SOCKS 5106
    ↓
IPv6出口
```



# 已验证环境

OpenWrt: 25.12 Snapshot

Dante: Dante v1.4.4


sockd位置：/usr/sbin/sockd




# 当前工作配置

IPv4配置：

```txt
logoutput: stderr

internal: 0.0.0.0 port = 5104
external: wan4

socksmethod: none
clientmethod: none

user.privileged: root
user.notprivileged: root

client pass {
}

socks pass {
}
```

IPv6配置：

```txt
logoutput: stderr

internal: 0.0.0.0 port = 5106
external: wan

socksmethod: none
clientmethod: none

user.privileged: root
user.notprivileged: root

client pass {
}

socks pass {
}
```



# 已发现问题

## Dante IPv6与ULA共存问题
当接口同时存在：

```txt
公网IPv6(GUA)
ULA(fd00::/8)
LinkLocal(fe80::)
```


例如：

```txt
2408:xxxx::xxxx
fdd8:xxxx::xxxx
fe80::xxxx
```

时：

```txt
external: wan
```

会导致：

```txt
SOCKS5 error (3)
Network unreachable
```


表现为 Dante 似乎选择了 ULA 地址作为源地址。

实验结论：

```txt
删除 WAN 接口上的 ULA 地址
    ↓
无需重启 Dante
    ↓
IPv6 SOCKS立即恢复
```


因此：

```txt
Dante 1.4.4 + external=<interface>
在多IPv6地址场景下存在地址选择问题

```


# 产品设计目标

避免用户直接编辑 Dante 配置文件。
全部通过 LuCI 界面管理。

---

# 需要实现的功能

## 页面位置

建议：

```txt
Services
 └── Dante SOCKS
```




## 基本配置页

### 全局开关

```txt
[ ] 启用 Dante

```


### IPv4实例

```txt
[ ] 启用 IPv4 SOCKS

监听地址
默认:
0.0.0.0

监听端口
默认:
5104

出口接口
默认:
wan
```



### IPv6实例

```txt
[ ] 启用 IPv6 SOCKS

监听地址
默认:
0.0.0.0

监听端口
默认:
5106

出口接口
默认:
wan.58
```



### 状态页
显示：

```txt
IPv4 SOCKS
运行中 / 已停止

IPv6 SOCKS
运行中 / 已停止
```


显示对应PID：

```txt
sockd PID
```

显示监听端口：

```txt
5104
5106
```



## UCI配置设计

文件：/etc/config/dante



格式：

```conf
config global
    option enabled '1'

config socks 'ipv4'
    option enabled '1'
    option bind '0.0.0.0'
    option port '5104'
    option external 'wan'

config socks 'ipv6'
    option enabled '1'
    option bind '0.0.0.0'
    option port '5106'
    option external 'wan.58'
```




## 配置生成机制

不要直接修改配置。

通过：/etc/init.d/dante


动态渲染：

```txt

/etc/dante/sockd-v4.conf
/etc/dante/sockd-v6.conf
```

并启动对应实例。


## 服务设计

使用：procd 管理多个实例。


示例架构：

```txt
Instance v4
    sockd-v4.conf

Instance v6
    sockd-v6.conf
```

支持：

```txt
service dante start
service dante stop
service dante restart
service dante reload
```

支持：respawn 自动拉起。

---

# 高级功能（第二阶段）

增加：

 - IPv6 ULA兼容模式
 - IPv6 GLA动态绑定

选项：

[ ] 自动清理ULA地址
[ ] 自动绑定GLA地址


启用后：

创建：

```txt
/etc/hotplug.d/iface/99-dante-remove-ula
```

逻辑：

```txt
接口上线
  ↓
获取external对应接口
  ↓
删除fd00::/8地址
```

这样规避 Dante 的地址选择问题。


# GitHub项目要求

请生成完整可编译 OpenWrt Package：

目录结构：

```txt
luci-app-dante/
├── Makefile
├── root/
│   ├── etc/config/dante
│   ├── etc/init.d/dante
│   └── usr/share/rpcd/acl.d/
├── htdocs/
├── luasrc/
├── luci-static/
└── po/zh_Hans/
```

如果采用新 LuCI JS 架构：

```txt
htdocs/luci-static/resources/view/
```

实现。


# 编码要求

- LuCI JS，不使用旧 Lua CBI
- OpenWrt 24.10+兼容
- OpenWrt 25.x兼容
- 支持国际化
- 中文默认翻译
- 不依赖任何第三方服务
- 不修改 Dante 源码
- 仅管理 Dante 配置与服务


# 输出要求

请直接生成完整 GitHub 项目：

- 完整目录结构
- Makefile
- init.d
- UCI 默认配置
- LuCI JS 页面
- ACL 文件
- po 翻译
- README.md
- 编译说明

最终可以直接放入 OpenWrt SDK 编译生成：

```txt
make package/luci-app-dante/compile V=s
```

并安装：

```txt
apk add luci-app-dante.ipk
```

得到可用 LuCI 管理界面。
