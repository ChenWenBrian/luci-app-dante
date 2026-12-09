# luci-app-dante

**English** · [简体中文](README.zh-CN.md)

[![Main branch build](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml) · [Download latest release](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)

LuCI application for managing multiple Dante SOCKS5 proxy instances on OpenWrt 24.10 and 25.12. It provides per-instance listeners, outbound devices and address families, access rules, optional authentication, live status, logs, and local traffic statistics.

## Installation

Download the packages for your OpenWrt version. The Simplified Chinese package is optional and should match the application version. [Latest GitHub Release](https://github.com/ChenWenBrian/luci-app-dante/releases/latest)

On OpenWrt 24.10, install the IPK files with `opkg`.

```sh
opkg install ./luci-app-dante_*.ipk
opkg install ./luci-i18n-dante-zh-cn_*.ipk
```

### OpenWrt 25.12

**One-time installation over SSH.** Copy the APKs for the chosen release to the router and run these commands from the directory containing them. This saves the initial key setup. `--allow-untrusted` lets APK accept packages without a trusted signature for that command, so use it only for files you trust. Each later upgrade still needs an SSH installation if you leave the key uninstalled.

```sh
apk add --allow-untrusted ./luci-app-dante-*.apk
apk add --allow-untrusted ./luci-i18n-dante-zh-cn-*.apk  # Optional
```

**Install and upgrade through LuCI.** For repeated testing or upgrades, download `luci-app-dante-apk.pem` from the Release and copy it to `/etc/apk/keys/` on your router once. Replace `192.168.1.1` with your router's address.

```sh
scp -O luci-app-dante-apk.pem root@192.168.1.1:/etc/apk/keys/
```

In LuCI, open **System → Software → Upload Package** and upload the signed application APK, followed by the optional Simplified Chinese APK from the same release. After the initial setup, APK verifies the signatures and you can upload later versions signed with the same key from the browser. You still download and upload each update manually.

The application depends on `luci-base` and `sockd`. The upstream `sockd` package ships a separate service using `/etc/init.d/sockd` and `/etc/sockd.conf`. If you only want the LuCI-managed service, stop and disable the stock service.

```sh
service sockd stop
service sockd disable
```

## Before enabling

A fresh installation leaves the global switch off. The preset instance listens on both IPv4 and IPv6 on port 1080 and accepts requests without authentication. Restrict access to trusted clients through the OpenWrt firewall before enabling Dante under **Services → Dante Socks → Information**. The application leaves firewall rules to OpenWrt. SOCKS5 username/password authentication sends the password in plaintext between the client and Dante. [RFC 1929](https://datatracker.ietf.org/doc/html/rfc1929#section-3)

## Configuration

The default `/etc/config/dante` contains one instance with `wan` as its outbound interface.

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

### Instances

Edit instances under **Services → Dante Socks** and use **Save & Apply** to activate changes.

- **Listen address and port** — choose an address assigned to the router or select **Any address** to listen on both address families. The port range is 1–65535. Enabled instances cannot use overlapping listening sockets, including wildcard addresses.
- **Outbound device and family** — choose a Linux device such as `eth1.58`, or an OpenWrt interface such as `@wan` or `@wan6`. The app resolves an OpenWrt interface to its current Layer 3 device. The outbound address family applies independently of the listen address.
- **Name** — display names can repeat. Leave the name blank to derive it from the listen address, port, and outbound family, for example `1080`, `5104.ipv4`, or `[2001:db8::1]:5106.ipv6`. The app validates generated configurations with `sockd -V` and stores them under `/var/run/luci-app-dante/`, for example `sockd-1080.conf` or `sockd-192.168.1.1-1080-ipv6.conf`.

### Access rules (ACL)

Open the instance's **Advanced settings**. Dante first checks `client pass` to decide whether the client can connect to the proxy. It then checks `socks pass` to decide whether to allow the proxy request. Each stage denies traffic that does not match an allow rule. With username/password authentication enabled, the client must also use an allowed account. [Dante rule reference](https://www.inet.no/dante/doc/latest/sockd.conf.5.html)

| Field | UCI option | Address to enter |
| --- | --- | --- |
| **Client pass — from** | `client_from` | The IP address or subnet of the client connecting to Dante. |
| **Client pass — to** | `client_to` | The router's listening IP address or subnet on which Dante accepts the connection. |
| **SOCKS pass — from** | `socks_from` | The client's IP address or subnet for an outgoing SOCKS request. |
| **SOCKS pass — to** | `socks_to` | The remote IP address or subnet the client requests through the proxy. |

Each field takes one IP address, one CIDR, or `0/0`. Use `0/0` to match both address families, `0.0.0.0/0` for any IPv4 address, or `::/0` for any IPv6 address. All four fields default to `0/0`. Hostnames, port filters, and separate deny rules are outside the scope of these fields.

**Limit access to a LAN subnet.** Set **Client pass — from** to `192.168.1.0/24` and leave the other three fields at their defaults. To also restrict which router address accepts connections, set **Client pass — to** to the router's LAN address, for example `192.168.1.1`.

**Limit TCP proxy destinations as well.** With the preceding restrictions, set **SOCKS pass — to** to `10.20.0.0/16`. A client in `192.168.1.0/24` can connect to Dante at `192.168.1.1`, then request a TCP connection to `10.20.0.10`. A TCP request to an address outside `10.20.0.0/16` is denied by the SOCKS rule. The equivalent options go inside the existing instance's `config socks` section.

```uci
option client_from '192.168.1.0/24'
option client_to '192.168.1.1'
option socks_from '0/0'
option socks_to '10.20.0.0/16'
```

Dante reverses the source and destination for `bindreply` and `udpreply`. The app reuses the same address pair for those reply rules, so a narrow SOCKS rule written for outgoing TCP can also reject BIND or UDP replies. The example above is for TCP CONNECT. Test the actual client traffic when using BIND or UDP. [Dante SOCKS command rules](https://www.inet.no/dante/doc/latest/config/server.html)

### Network recovery

Adjust these values in **Global settings** and apply the changes. Existing configurations use the defaults for absent settings.

| Setting | UCI option | Default | Range |
| --- | --- | --- | --- |
| Fast retry interval | `network_retry_interval` | 5 seconds | 1–300 seconds |
| Fast retry count | `network_retry_count` | 6 retries | 0–60 retries |
| Fallback check interval | `network_check_interval` | 30 seconds | 1–3600 seconds |

The shared monitor checks after interface events and on a timer. If the outbound device, an address in the selected family, or a specific listen address is temporarily unavailable, the instance shows **Waiting for network**. After the fast retries, the monitor uses the fallback interval. A count of `0` skips fast retries while retaining interface-event and fallback checks. Instances with a configuration error need a configuration fix and a fresh apply or start.

The monitor detects changes to the device, its identity, and its relevant addresses. Only affected instances are updated. Existing connections on a restarted instance may be interrupted. A manually stopped instance stays stopped during network recovery. If you configured a specific listen address, the instance waits for that address to return.

For IPv6 outbound traffic, a link-local address alone is insufficient. A usable ULA can satisfy the readiness check. Dante still selects the source address when a device has several addresses, and the app does not prefer GUA over ULA. [Dante FAQ](https://www.inet.no/dante/doc/faq.html)

### Accounts and authentication

Instances default to **No authentication**. To require credentials, create one or more dedicated users in **Account settings**, then go to the instance's **Advanced settings**, select **Username and password**, and choose the allowed accounts. UCI stores this selection as `option auth 'username'` and `list auth_user '<account>'`.

- Usernames are 1–32 characters, start with a lowercase letter or underscore, and may contain lowercase letters, digits, underscores, or hyphens. They must be unique on the router.
- New passwords are **6–32 printable ASCII characters**. Letters, digits, symbols, and ordinary spaces are allowed. When editing, the username is read-only and a blank password keeps the current password.
- Descriptions are optional and may contain up to 240 UTF-8 bytes on one line, without ASCII control characters. They appear in the account list and are stored under `/etc/dante/accounts/`, which the package includes in the OpenWrt sysupgrade backup list.
- Managed users have the `dante` primary group and an app-specific ownership marker. They have no login shell, dedicated home directory, or LuCI login entry. Dante checks passwords against the system shadow database.

Account actions take effect immediately. Before deleting an account, remove it from the instances that use it and apply those changes. For creation, deletion, and password changes, install the optional `shadow-useradd`, `shadow-userdel`, and `shadow-chpasswd` packages. Initial creation of the `dante` group also needs `shadow-groupadd`. When tools are missing, the account tab lists them and links to a filtered **Software** page. Existing account authentication and description editing remain available.

### Upgrades

Package upgrades preserve `/etc/config/dante`. If the factory template differs, the installer writes it to `/etc/config/dante.original` for comparison. The package owns `/etc/init.d/dante`. Back up that path before installing over a custom init script.

Instances that used an older system account, a test account created with 1.1.0 or 1.1.1, or inherited username authentication need an explicit choice under **Advanced settings**. Select a current managed account or explicitly choose **No authentication**, then apply. The instance stays stopped until you make that choice.

## Service management

**Information** shows the installed version, global enable switch, and uptime of the oldest running proxy instance. Its buttons start, stop, or restart the service using applied settings. The **Status** column shows each running instance's PID and provides per-instance controls, including stopping an instance while it waits for the network. Starting an instance requires both the global switch and the instance switch to be enabled. These controls leave the saved enable switches as they are. A per-instance manual stop lasts until you start it again or reboot the router.

```sh
service dante start
service dante stop
service dante restart
service dante reload
service dante set_instance start default
service dante set_instance stop default
```

Replace `default` with the UCI section ID when controlling another instance. In the procd list, `.network` is the shared monitor. Use the **Logs** tab or the following commands to inspect the service.

```sh
ubus call service list '{"name":"dante"}'
sh /usr/libexec/dante-info.sh network
sh /usr/libexec/dante-log.sh
```

## Local traffic statistics

Open **Services → Dante Socks → Traffic statistics**, enable collection, select a mode, and click **Save & Apply**. Collection is disabled by default. The instance list shows **Today's traffic** as received (Input) / sent (Output) from the router's perspective. Click an instance's total to open both charts.

### Collection modes and dependencies

Both modes require `ucode-mod-uloop` for the statistics worker and an `nft` command that supports JSON output and counters. Install `ucode-mod-uloop` from your firmware's package feeds if it is missing. The tab checks the selected mode when opened and when you change modes. The status reports the collection that is actually running.

| Mode | What it counts | Requirements and limitations |
| --- | --- | --- |
| **Process-level** | TCP and UDP packets associated with each Dante instance's cgroup, including the client and upstream sides. | Requires cgroup v2 and nftables `socket cgroupv2` support, typically supplied by `kmod-nft-socket`. Select firewall zones, Linux devices, or OpenWrt logical interfaces to limit the scope. A packet matching multiple selections is counted once. Leave both fields empty to count all matching instance traffic. |
| **TCP listening port** | Client-side TCP traffic on verified Dante listening addresses and ports. | Works without `kmod-nft-socket`. Upstream connections and UDP are excluded. Zone and interface filters apply only in process-level mode. The app uses connection tracking when available. If the firmware lacks those nftables matches, other TCP traffic using the same local address and port may also be counted. |

On a custom or snapshot firmware that cannot install the matching kernel module, select **TCP listening port** if its dependency check passes. Mode selection is manual. Each mode keeps its own history, and charts and today's totals use the active mode's data. If you change filters within process-level mode, the retained portion of the chart can contain traffic collected under the earlier scope.

### Charts and retention

- **Minute trend** defaults to the last hour. Choose the last 15 minutes, 1 hour, 6 hours, 24 hours, or 72 hours, or enter a custom range up to 72 hours. Minute details are kept for 7 days by default.
- **Traffic totals** defaults to the latest 24 local hourly buckets, including the current hour. Presets also cover the last 7 or 30 days. Custom ranges use whole-hour boundaries. Ranges of at least 48 hours are grouped by day. The app uses saved minute samples to calculate the unfinished current hour. Hourly archives are kept for 30 days by default.
- Both charts use the router's configured time zone for queries, display, and calendar boundaries. They show the collection start time, the accumulated total, and the selected interval's total. The saved-record view shows the underlying data, and gaps indicate intervals without complete samples.

History is kept in RAM under `/tmp/luci-app-dante/traffic-v2/` and is lost when the router reboots. Adjust retention in the tab and use **Save & Apply**.

### Restarting, stopping, and clearing

- **Enable traffic statistics** and **Save & Apply** save settings in `/etc/config/dante`. Collection starts with Dante when both switches are enabled. Turning the traffic switch off and applying it stops collection and disables automatic startup for the child process.
- **Restart** uses the saved settings and restarts only the statistics process. It takes a final counter snapshot, removes the `inet dante_traffic` nftables table, and starts a new process that rebuilds the rules and counters. The worker PID and collection uptime start anew.
- **Stop** takes a final counter snapshot, removes the table and its counters, and stops the statistics process for the current boot. A regular reload leaves it stopped. A router reboot reads the saved switch again. Proxy instances and saved statistics remain available.
- **Clear traffic history** clears saved history and totals across all instances in both modes, even when collection is stopped. Settings and the enable switch are retained.

The collector runs as the `.traffic` procd instance under `dante`. Upgrading from a version with a separate traffic service removes its startup entries, rules and RAM history. Configure collection again using the new switch. To check the state, worker PID, and installed rules over SSH, run these commands. After a successful stop, `nft` reports that the table does not exist.

```sh
ubus call dante-traffic get_scope
nft list table inet dante_traffic
```

## Troubleshooting

- **Waiting for network** — hover over the status for the reason. For a logical interface, check `ubus call network.interface.wan6 status`. For a Linux device, check `ip address show dev eth0`. Substitute your interface or device name.
- **Configuration error or repeated exits** — check **Logs** for the affected instance and Dante's validation message. If `/usr/sbin/sockd` is missing, verify that `sockd` is installed. An unprivileged-UID warning can appear alongside a separate address bind error because the generated configuration currently sets that UID to 0.
- **SOCKS5 reply 3 on IPv6** — the network is unreachable. Check the IPv6 route to the destination and whether Dante's selected source address can reach it. [RFC 1928](https://datatracker.ietf.org/doc/html/rfc1928#section-6)
- **Missing account tools** — open **Software** from **Account settings**, update the package lists if needed, and install the listed packages from your firmware's feeds. Return to **Account settings** and click **Refresh**.
- **Old page or missing menu after upgrade** — reopen **Services → Dante Socks**. The menu uses a versioned JavaScript filename. If the menu remains missing, reload `rpcd` and `uhttpd`, then refresh the browser.

```sh
service rpcd reload
service uhttpd reload
```

## Builds and releases

Relevant changes to `main`, pull requests, and manual runs trigger the build workflow. After both checksum-verified OpenWrt SDK jobs pass on `main`, the workflow publishes the application and the matching Simplified Chinese package. Per-SDK packages and build logs are retained as Actions artifacts for 14 days. [Build workflow](https://github.com/ChenWenBrian/luci-app-dante/actions/workflows/build.yml) · [GitHub Releases](https://github.com/ChenWenBrian/luci-app-dante/releases)

The `main` release job signs both 25.12 APKs and verifies them against the [project public key](.github/keys/luci-app-dante-apk.pem). Pull request builds are unsigned. To configure signing, open **Settings → Environments → apk-release** in GitHub, restrict deployments to `main`, and add an environment secret named `APK_SIGNING_PRIVATE_KEY` with the existing matching private PEM. Keep the private key outside version control. A missing secret or failed verification stops publication.

The three-part version in `Makefile` determines both package versions and the release tag, for example `v1.3.0`. Increment the last number for fixes, the middle number for features, and the first number for major releases. A rebuild of the same version retains the existing published release.

### Build with an OpenWrt SDK

Extract a fresh x86_64 SDK to a Linux filesystem. Set `repo` to the absolute path of this checkout and run the following in the SDK directory.

```sh
mkdir -p ../packages
bash "$repo/.github/scripts/build-package.sh" openwrt-24.10 "$(realpath ../packages)"
```

Use `openwrt-25.12` with a 25.12 SDK. The script configures the SDK and writes the application and Chinese language packages to the output directory. Verify runtime behavior on the target router.

## License

GPL-2.0-only
