#!/usr/bin/env bash
set -euo pipefail

output=$1
path="releases/$SDK_VERSION/targets/x86/64/$SDK_ARCHIVE"
partial=$(mktemp "$output.part.XXXXXX")
trap 'rm -f -- "$partial"' EXIT

# Resume interrupted transfers across mirrors. Only publish a verified archive.
for host in downloads.openwrt.org mirror-03.infra.openwrt.org downloads.openwrt.org; do
    echo "Downloading $SDK_ARCHIVE from $host (offset $(stat -c %s "$partial"))"
    if curl --fail --location --silent --show-error --connect-timeout 20 --max-time 300 \
        --speed-limit 1024 --speed-time 45 --continue-at - --output "$partial" "https://$host/$path"; then
        if printf '%s  %s\n' "$SDK_SHA256" "$partial" | sha256sum --check; then
            # The SDK container reads this public archive under a different UID.
            chmod 0644 "$partial"
            mv -f -- "$partial" "$output"
            exit 0
        fi
        echo "Checksum mismatch from $host, discarding partial archive" >&2
        : > "$partial"
    else
        status=$?
        # A server may reject a range request or report an invalid offset.
        if [[ $status == 33 || $status == 36 ]]; then
            : > "$partial"
        fi
    fi
done
echo "Failed to download and verify $SDK_ARCHIVE" >&2
exit 1
