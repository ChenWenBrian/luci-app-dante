#!/usr/bin/env bash
set -euo pipefail

apk_tool=$1
output_dir=$2
shift 2
signing_key=${OPENWRT_APK_SIGNING_KEY:?Set OPENWRT_APK_SIGNING_KEY to the private key file}
public_key="$(dirname "$0")/../keys/luci-app-dante-apk.pem"

stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/keys"
cp "$public_key" "$stage/keys/"
signed_packages=()
for package in "$@"; do
    signed="$stage/${package##*/}"
    cp "$package" "$signed"
    "$apk_tool" --allow-untrusted adbsign --reset-signatures --sign-key "$signing_key" "$signed"
    "$apk_tool" --keys-dir "$stage/keys" verify "$signed"
    signed_packages+=("$signed")
done

mkdir -p "$output_dir"
install -m 0644 "${signed_packages[@]}" "$public_key" "$output_dir/"
