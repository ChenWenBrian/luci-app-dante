#!/usr/bin/env bash
set -euo pipefail

output=$1
curl --fail --location --retry 2 --connect-timeout 20 --max-time 180 \
    --output "$output" \
    "https://downloads.openwrt.org/releases/$SDK_VERSION/targets/x86/64/$SDK_ARCHIVE"
printf '%s  %s\n' "$SDK_SHA256" "$output" | sha256sum --check
