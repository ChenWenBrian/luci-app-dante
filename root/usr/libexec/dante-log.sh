#!/bin/sh

logs="$(/sbin/logread)" || exit 1
printf '%s\n' "$logs" | awk '
	/ daemon\.[a-z]+ dante(\[[0-9]+\])?: / ||
	/ local5\.[a-z]+ sockd\[[0-9]+\]: / ||
	/ daemon\.[a-z]+ procd(\[[0-9]+\])?: .*dante::/' | tail -n 200
