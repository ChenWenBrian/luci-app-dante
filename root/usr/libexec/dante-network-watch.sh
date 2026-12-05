#!/bin/sh

fallback=$3
sleeper=''
changed=0
trap 'changed=1; [ -z "$sleeper" ] || kill "$sleeper" 2>/dev/null' USR1
trap '[ -z "$sleeper" ] || kill "$sleeper" 2>/dev/null; exit 0' TERM INT
printf '%s\n' "$$" > /var/run/luci-app-dante/network.monitor.pid

while :; do
	changed=0
	delay="$(/etc/init.d/dante reconcile_network)" || delay=$fallback
	case "$delay" in ''|0|*[!0-9]*) delay=$fallback ;; esac
	[ "$changed" = 0 ] || continue
	sleep "$delay" &
	sleeper=$!
	[ "$changed" = 0 ] || kill "$sleeper" 2>/dev/null
	wait "$sleeper"
	sleeper=''
done
