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

On start or reload, `/etc/init.d/dante` generates and verifies
`/var/run/luci-app-dante-socks/sockd-ipv4.conf` and
`/var/run/luci-app-dante-socks/sockd-ipv6.conf`. The runtime directory keeps these files
apart from manual configurations in `/etc/dante`.

Before installing over a manually deployed Dante service, back up its init script if it
also uses `/etc/init.d/dante`. That path is owned by this package.

## Build with GitHub Actions

1. Push the repository to GitHub.
2. Open **Actions** and select **Build OpenWrt packages**.
3. Choose **Run workflow**, or push a relevant change to `main`.
4. Download the Artifact matching the router release:
   - `luci-app-dante-socks-openwrt-24.10`
   - `luci-app-dante-socks-openwrt-25.12`

Each successful build produces the application, its Simplified Chinese translation and a
build log. The build log is uploaded if the container build fails. Both jobs unpack a
checksum-pinned official release SDK inside the x86_64 SDK container. The application
contains only scripts and data and is packaged for all architectures.

The build loads the package definitions from the base, packages and LuCI feeds, disables
bulk package selection and selects the application and its Chinese translation. For this
script-only application the SDK builds LuCI's host tools and packages both outputs. The
router's package manager resolves `luci-base`, `sockd` and their runtime dependencies.

An Actions build verifies SDK compilation only. Runtime behavior still needs to be tested
on the target router.

## Build with an OpenWrt SDK

To reproduce CI, unpack a fresh x86_64 SDK on a Linux filesystem. Set `repo` to the
absolute path of this checkout and run the following in the SDK directory:

```sh
mkdir -p ../packages
bash "$repo/.github/scripts/build-package.sh" openwrt-24.10 "$(realpath ../packages)"
```

Use `openwrt-25.12` with a 25.12 SDK. The script configures the SDK for this package.
The installed Dante executable is expected at `/usr/sbin/sockd`.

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
