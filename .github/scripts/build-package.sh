#!/usr/bin/env bash
set -euo pipefail

# Run from an extracted SDK or from the working directory of its container image.
source_dir=$(cd "$(dirname "$0")/../.." && pwd)
output_dir=${2:-/out}
signing_key=${OPENWRT_APK_SIGNING_KEY:-}
if [[ -n $signing_key && ( $1 != openwrt-25.12 || $signing_key != /* || ! -r $signing_key ) ]]; then
    echo 'OPENWRT_APK_SIGNING_KEY must be a readable absolute path for an OpenWrt 25.12 build.' >&2
    exit 1
fi
if [[ -f setup.sh ]]; then
    bash setup.sh
fi

app=luci-app-dante
translation=luci-i18n-dante-zh-cn
package_source="package/$app"
mkdir -p "$package_source"
# A reused SDK must not package files removed from the source tree.
rm -rf -- "$package_source/htdocs" "$package_source/root" "$package_source/po"
cp -R "$source_dir"/{Makefile,htdocs,root,po} "$package_source/"
chmod +x "$package_source/root/etc/init.d/dante"

if [[ -n ${OPENWRT_FEEDS_CONF:-} ]]; then
    cp "$OPENWRT_FEEDS_CONF" feeds.conf
else
    # Preserve the SDK's branch/revision for each feed.
    sed -nE '/^src-git(-full)? ([-][^ ]+ )*(base|packages|luci) /{
        s/^src-git-full /src-git /
        s@https://git.openwrt.org/(openwrt|feed|project)/@https://github.com/openwrt/@
        p
    }' feeds.conf.default > feeds.conf
fi
./scripts/feeds update -a
./scripts/feeds install luci-base sockd

cat > .config <<EOF
# CONFIG_ALL is not set
# CONFIG_ALL_KMODS is not set
# CONFIG_ALL_NONSHARED is not set
CONFIG_PACKAGE_${app}=m
CONFIG_LUCI_LANG_zh_Hans=y
EOF
make defconfig
grep -Fx "CONFIG_PACKAGE_${app}=m" .config
grep -Ex "CONFIG_PACKAGE_${translation}=[my]" .config
# This package only installs scripts, JS and translations. Its only build tools
# are LuCI's jsmin and po2lmo. Override this target's package prerequisites;
# the SDK still supplies the packaging/signing rules and runtime metadata.
target="package/$app/compile"
make "package/$app/clean"
build_workspace=$(mktemp -d)
trap 'rm -rf -- "$build_workspace"' EXIT
build_started="$build_workspace/build-started"
touch "$build_started"
make -j"$(nproc)" "$target" "$target=package/feeds/luci/luci-base/host/compile" V=s

packages=()
for name in "$app" "$translation"; do
    case "$1" in
        openwrt-24.10) pattern="${name}_*.ipk" ;;
        openwrt-25.12) pattern="${name}-*.apk" ;;
        *) echo "Unknown SDK branch: $1" >&2; exit 1 ;;
    esac
    mapfile -t files < <(find bin/packages -type f -name "$pattern" -newer "$build_started")
    if [[ ${#files[@]} -ne 1 ]]; then
        echo "Expected one $pattern, found ${#files[@]}" >&2
        exit 1
    fi
    packages+=("${files[0]}")
done

if [[ -n $signing_key ]]; then
    bash "$source_dir/.github/scripts/sign-apks.sh" staging_dir/host/bin/apk "$output_dir" "${packages[@]}"
else
    install -m 0644 "${packages[@]}" "$output_dir/"
fi
