# Sourced by the init script. Runtime state is serialized by its procd lock.
NETWORK_MONITOR=.network

network_settings() {
	local key default min max value
	for key in retry_interval retry_count check_interval; do
		case "$key" in
			retry_interval) default=5 min=1 max=300 ;;
			retry_count) default=6 min=0 max=60 ;;
			check_interval) default=30 min=1 max=3600 ;;
		esac
		config_get value global "network_$key" "$default"
		case "$value" in ''|*[!0-9]*) value=$default ;; esac
		if ! [ "$value" -ge "$min" ] 2>/dev/null || ! [ "$value" -le "$max" ] 2>/dev/null; then
			value=$default
		fi
		# Normalize leading zeros before using the setting in shell arithmetic.
		value="${value#"${value%%[!0]*}"}"
		export "network_$key=${value:-0}"
	done
}

network_snapshot() {
	local output
	output="$(LC_ALL=C ip address show)" || return 1
	printf '%s\n' "$output" | awk '
		/^[0-9]+: / {
			index_number = $1; sub(/:$/, "", index_number)
			device = $2; sub(/[@:].*$/, "", device)
			up = ($0 ~ /[<,]UP[,>]/)
			if (up) print device, index_number, "link", "-"
		}
		up && ($1 == "inet" || $1 == "inet6") && $0 !~ /[[:space:]](tentative|dadfailed)([[:space:]]|$)/ {
			address = $2; sub(/\/.*/, "", address)
			print device, index_number, $1, address
		}' | sort -u
}

network_fingerprint() {
	local details listener
	details="$(printf '%s\n' "$snapshot" | awk -v dev="$device" -v family="$family" '
		$1 == dev && $3 == "link" { index_number = $2 }
		$1 == dev && ($3 == "inet" && family != "ipv6" || $3 == "inet6" && family != "ipv4" && $4 !~ /^fe[89ab]/) {
			addresses = addresses "," $4
		}
		END { if (index_number && addresses != "") print index_number addresses }
	')"
	if [ -z "$details" ]; then
		wait_reason=no_address
		return 1
	fi
	case "$bind" in
		any|0.0.0.0|::) listener='*' ;;
		*)
			listener="$(printf '%s\n' "$snapshot" | awk -v ip="$bind" '$4 == ip { printf "%s,%s;", $1, $2 }')"
			if [ -z "$listener" ]; then
				wait_reason=no_listener
				return 1
			fi
			;;
	esac
	network_key="$device,$details;$listener"
}

network_state() {
	local file="$CONFIG_DIR/network/$section" temporary="$CONFIG_DIR/network/.$section"
	printf '%s|%s|%s|%s|%s\n' "$@" > "$temporary" && mv -f "$temporary" "$file"
}

network_wait() {
	if [ "$previous_state" != waiting ]; then
		remaining=$network_retry_count
		case "$wait_reason" in
			no_device) logger -t dante -p daemon.notice "$section: waiting for outbound device ($external)" ;;
			no_address) logger -t dante -p daemon.notice "$section: waiting for a usable outbound address ($external, $family)" ;;
			no_listener) logger -t dante -p daemon.notice "$section: waiting for the listening address ($bind)" ;;
			bind_pending) logger -t dante -p daemon.notice "$section: waiting for an address Dante can bind ($external)" ;;
		esac
	elif [ "$network_only" != 1 ]; then
		remaining=$network_retry_count
	elif [ "$now" -lt "$due" ]; then
		network_state waiting "$network_key" "$remaining" "$due" "$wait_reason"
		return
	elif [ "$remaining" -gt 0 ]; then
		remaining=$((remaining - 1))
	fi
	if [ "$remaining" -gt 0 ]; then
		due=$((now + network_retry_interval))
	else
		due=$((now + network_check_interval))
	fi
	network_state waiting "$network_key" "$remaining" "$due" "$wait_reason"
}
