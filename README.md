# luci-app-dante

**English** · [简体中文](README.zh-CN.md)

[![Main branch build](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml) · [Download latest release](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)

OpenWrt LuCI application for managing Dante SOCKS proxy instances.

## Features

- LuCI JavaScript interface for OpenWrt 24.10 and 25.12.
- Add, edit and remove instances from one LuCI table with live status.
- Configurable listening address, port, outbound address family, device and access rules.
- Logs for configuration and startup failures.
- UCI-backed configuration and dynamically generated Dante configuration files.
- Separate procd instances, PID visibility and automatic respawn.
- Simplified Chinese translation.
- GitHub Actions builds for the OpenWrt 24.10 and 25.12 SDK branches.

Advanced IPv6 GUA selection and ULA handling are intentionally deferred to a later release.

## Security warning

By default the instance listens on all IPv4 and IPv6 addresses and accepts SOCKS requests
without authentication. SOCKS5 username/password authentication sends credentials in
plaintext between the client and Dante. Use a trusted network.

The global switch is disabled on a fresh installation. Before enabling it, use the OpenWrt
firewall to allow proxy access only from trusted LAN clients. This package leaves firewall
rules to OpenWrt.

## Configuration

The persistent configuration is `/etc/config/dante`:

```uci
config global 'global'
	option enabled '0'

config socks 'default'
	option enabled '1'
	option bind 'any'
	option port '1080'
	option family 'any'
	option external '@wan'
```

**Global settings** controls network recovery. The default fast retry interval is 5 seconds,
with 6 retries and a shared fallback check every 30 seconds. Set the retry count to 0 to
skip fast retries. Instances with unavailable addresses show **Waiting for network**.
Recovery updates affected instances and respects manual stops. An IPv6 link-local address
alone keeps an outbound instance waiting. ULA addresses are eligible.

In **Services → Dante Socks**, choose an address from the router's devices
or select **Any address** to listen on both address families. The outbound address family
controls the destinations Dante can connect to. Select a Linux device such as `eth1.58`
or an OpenWrt interface such as `@wan`, which resolves to its current Layer 3 device.

Under **Advanced settings**, set the `from` and `to` addresses of `client pass` and `socks pass`
using an IP address, a CIDR or `0/0`. The default `0/0` matches both IP families.

Create a dedicated SOCKS account in **Account settings**, for example `alice`. The app uses
the `dante` primary group and gives these accounts no login shell, home directory or
LuCI login entry. Dante verifies passwords against the system shadow database. Account
creation, password changes and deletion take effect immediately. Remove an account from
all instances and apply the change before deleting it.

Use the account description to record its purpose. Editing keeps the username fixed and
leaving the password blank keeps the current password. Descriptions are available even
when the optional account tools are unavailable.

Account management uses the optional `shadow-useradd`, `shadow-userdel` and `shadow-chpasswd`
packages, plus `shadow-groupadd` to create the group the first time. The account tab links to
the filtered Software page if tools are missing. The proxy and existing managed accounts
keep working while the tools are unavailable.

Instances default to **No authentication**. To require credentials, select **Username and
password** under **Advanced settings** and choose one or more available Dante accounts.
UCI stores the method and selected usernames as `option auth 'username'` and
`list auth_user '<account>'`.

On package upgrades, `/etc/config/dante` is preserved. A different factory template is
written to `/etc/config/dante.original` for comparison. Instances using system accounts,
test accounts from `1.1.0` and `1.1.1`, or inherited authentication stay stopped until you select a dedicated account
or explicitly choose no authentication and apply the change.

The init script verifies each generated configuration with `sockd -V`. Files in
`/var/run/luci-app-dante/` include the port and omit unrestricted settings. Examples are
`sockd-1080.conf` and `sockd-192.168.1.1-1080-ipv6.conf`. An instance with an empty name
uses a display name such as `1080`, `5104.ipv4` or `[2001:db8::1]:5106.ipv6`. Enabled
instances must have distinct listening sockets, including wildcard bindings.

Before installing over a manually deployed Dante service, back up its init script if it
also uses `/etc/init.d/dante`. That path is owned by this package.

## Builds and releases

The [build workflow](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml)
runs for relevant changes to `main`, pull requests, and manual runs. A build of `main`
publishes a [GitHub Release](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)
after both SDK jobs pass. Release tags use the three-part version from `Makefile`, for example
`v1.1.0`. Bump the last number for fixes, the middle number for features and the first number
for a major release. Rebuilding the same version retains the existing published release.

Each release includes the application and the matching Simplified Chinese language
package. Both use the same version from `Makefile`. Download the
`.ipk` files for OpenWrt 24.10 or the `.apk` files for OpenWrt 25.12.

Actions artifacts retain the per-SDK packages and build logs for 14 days. The workflow
uses checksum-pinned official SDKs and verifies packaging. Test runtime behavior on the
target router.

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

Download the matching files from the
[latest release](https://github.com/ChenWenBrian/luci-app-dante/releases/latest).
On OpenWrt 24.10, install with `opkg`.

```sh
opkg install ./luci-app-dante_*.ipk
opkg install ./luci-i18n-dante-zh-cn_*.ipk
```

On OpenWrt 25.12, install with `apk`.

```sh
apk add --allow-untrusted ./luci-app-dante-*.apk
apk add --allow-untrusted ./luci-i18n-dante-zh-cn-*.apk
```

The Simplified Chinese package is optional.
After installation, open **Services → Dante Socks**. Verify the outbound device and
access rules, enable Dante globally, then save and apply.

The upstream `sockd` package also ships its own `/etc/init.d/sockd` service using
`/etc/sockd.conf`. It is separate from this application's `dante` service. If the stock
instance is not needed, disable it explicitly to avoid running an unmanaged extra proxy:

```sh
service sockd stop
service sockd disable
```

## Service management

The **Information** tab shows the installed application version, the enable switch and the
runtime of the oldest active instance. Its buttons start, stop or restart the service using
the applied configuration. Select **Logs** on the same page to see recent Dante messages.

Use **Start** or **Stop** in an instance's **Status** column to control its process.
These buttons leave the saved enable switches alone. A manual stop lasts until you start
the instance again or reboot the router. Starting an instance requires both enable switches.

```sh
service dante start
service dante stop
service dante restart
service dante reload
```

Each UCI instance appears in procd under its section ID. Inspect them with:

```sh
ubus call service list '{"name":"dante"}'
pgrep -a sockd
ss -lntp | grep -E ':1080\b'
sh /usr/libexec/dante-log.sh
```

## Troubleshooting

- **Dante executable not found:** install the `sockd` package and verify
  `/usr/sbin/sockd` exists.
- **Instance repeatedly exits:** open **Logs** and verify the outbound device
  exists and has an address of the required family.
- **Configuration is rejected:** open **Logs** to see the instance and the validation error.
- **An older Dante page appears after upgrading:** reopen **Services → Dante Socks**.
  Starting with `1.1.2`, the menu loads a JavaScript file with a versioned name.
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
