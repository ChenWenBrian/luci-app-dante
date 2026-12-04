#!/bin/sh

case "$1" in
	version)
		if command -v opkg >/dev/null; then
			opkg status luci-app-dante | awk '$1 == "Version:" { print $2; exit }'
		elif command -v apk >/dev/null; then
			apk list -I luci-app-dante | awk '$1 ~ /^luci-app-dante-/ { sub(/^luci-app-dante-/, "", $1); print $1; exit }'
		fi
		;;
	uptime)
		pids="$(ubus call service list '{"name":"dante"}' | jsonfilter -e '@.dante.instances[*].pid')"
		[ -n "$pids" ] || exit 0
		# OpenWrt's Linux targets report /proc process start times in USER_HZ ticks.
		ticks="$(getconf CLK_TCK 2>/dev/null)"
		case "$ticks" in ''|0|*[!0-9]*) ticks=100 ;; esac
		awk -v pids="$pids" -v ticks="$ticks" 'BEGIN {
			if ((getline < "/proc/uptime") != 1) exit 1
			uptime = $1
			n = split(pids, ids, /[[:space:]]+/)
			for (i = 1; i <= n; i++) {
				if (ids[i] !~ /^[0-9]+$/) continue
				path = "/proc/" ids[i] "/stat"
				if ((getline stat < path) != 1) continue
				close(path)
				sub(/^.*\) /, "", stat)
				if (split(stat, fields, /[[:space:]]+/) < 20 || fields[20] !~ /^[0-9]+$/) continue
				start = fields[20] / ticks
				if (start <= uptime && (!found || start < oldest)) {
					oldest = start
					found = 1
				}
			}
			if (found) print int(uptime - oldest)
		}'
		;;
	*) exit 1 ;;
esac
