# luci-app-dante-socks

OpenWrt LuCI application for managing dedicated IPv4 and IPv6 Dante SOCKS5 instances.

## Features

- LuCI JavaScript interface for OpenWrt 24.10 and 25.x.
- Fixed IPv4 and IPv6 instances with independent ports and external devices.
- UCI-backed configuration and dynamically generated Dante configuration files.
- Separate procd instances, PID visibility and automatic respawn.
- Simplified Chinese translation.
- GitHub Actions builds for the OpenWrt 24.10 and 25.12 SDK branches.

Advanced IPv6 GUA selection and ULA handling are intentionally deferred to a later release.

## Security warning

The generated Dante configuration uses `clientmethod: none` and `socksmethod: none`.
The default listen address is `0.0.0.0`, so an enabled instance accepts connections on
all IPv4 addresses unless the firewall prevents it.

The global switch is disabled on a fresh installation. Before enabling it, restrict ports
5104 and 5106 to trusted LAN clients with the OpenWrt firewall. This package does not add,
remove or modify firewall rules.

## Configuration

The persistent configuration is `/etc/config/dante`:

```uci
config global 'global'
	option enabled '0'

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

`external` is a Linux network device name, not necessarily an OpenWrt logical network
name. Examples include `wan`, `wan.58`, `eth1.58` and `pppoe-wan`. Check the device name
in LuCI or with `ip link`.

Do not edit `/etc/dante/sockd-v4.conf` or `/etc/dante/sockd-v6.conf`; they are generated
by `/etc/init.d/dante` whenever the service starts or reloads.

## Build with GitHub Actions

1. Push the repository to GitHub.
2. Open **Actions** and select **Build OpenWrt packages**.
3. Choose **Run workflow**, or push a relevant change to `main`.
4. Download the Artifact matching the router release:
   - `luci-app-dante-socks-openwrt-24.10`
   - `luci-app-dante-socks-openwrt-25.12`

Each Artifact contains the main application package, the Simplified Chinese translation
package when generated, and the build logs. The workflow builds against x86_64 SDKs, but
this application contains no native binaries and is declared as architecture `all`.

The workflow intentionally leaves the SDK Action's `PACKAGES` variable unset. Its
specific-package mode addresses `package/<name>` directly, while this repository is
installed as a linked custom feed under `package/feeds/`. Because this repository contains
only this application, the feed-wide mode still builds only the intended LuCI packages.

An Actions build verifies SDK compilation only. Runtime behavior still needs to be tested
on the target router.

## Build with an OpenWrt SDK

Add this repository as a package in an SDK that has the LuCI and packages feeds installed,
then run:

```sh
make defconfig
make package/luci-app-dante-socks/clean
make package/luci-app-dante-socks/compile V=s
```

The package declares a dependency on OpenWrt's `sockd` package (built from the Dante
source package). The installed executable is expected at `/usr/sbin/sockd`.

## Installation

For OpenWrt 24.10 using opkg:

```sh
opkg install ./luci-app-dante-socks_*.ipk
opkg install ./luci-i18n-dante-socks-zh-cn_*.ipk
```

For OpenWrt 25.12 using apk:

```sh
apk add --allow-untrusted ./luci-app-dante-socks-*.apk
apk add --allow-untrusted ./luci-i18n-dante-socks-zh-cn-*.apk
```

If the translation package is absent, the English interface remains fully functional.
After installation, open **Services → Dante SOCKS**. Configure the actual external device,
enable the required instances, enable Dante globally, then save and apply.

The upstream `sockd` package also ships its own `/etc/init.d/sockd` service using
`/etc/sockd.conf`. It is separate from this application's `dante` service. If the stock
instance is not needed, disable it explicitly to avoid running an unmanaged extra proxy:

```sh
service sockd stop
service sockd disable
```

## Service management

```sh
service dante start
service dante stop
service dante restart
service dante reload
```

The service registers the procd instances `ipv4` and `ipv6`. Inspect them with:

```sh
ubus call service list '{"name":"dante"}'
pgrep -a sockd
ss -lntp | grep -E ':(5104|5106)\b'
logread -e dante
```

## Troubleshooting

- **Dante executable not found:** install the `dante` package and verify
  `/usr/sbin/sockd` exists.
- **Instance repeatedly exits:** inspect `logread -e dante`; verify the external device
  exists and has an address of the required family.
- **Configuration is rejected:** verify that bind is an IP address, port is in the range
  1-65535 and external contains a Linux device name.
- **SOCKS5 error 3 on IPv6:** Dante may have selected an unusable ULA when the external
  device has several IPv6 addresses. Automatic GUA selection is planned but is not part
  of this release.
- **LuCI page is missing after upgrade:** reload rpcd and uhttpd, then refresh the browser:

  ```sh
  service rpcd reload
  service uhttpd reload
  ```

## License

GPL-2.0-only
