dante_shell=/usr/libexec/dante/no-login
dante_group=dante
dante_gecos='Dante SOCKS account'

valid_dante_username() {
	case "$1" in ''|[!a-z_]*|*[!a-z0-9_-]*) return 1 ;; esac
	[ "${#1}" -le 32 ]
}

dante_group_id() {
	awk -F: -v name="$dante_group" '$1 == name && $3 ~ /^[1-9][0-9]*$/ { print $3; exit }' /etc/group
}

dante_managed_users() {
	local gid
	gid="$(dante_group_id)" || return 1
	[ -n "$gid" ] || return 0
	awk -F: -v shell="$dante_shell" -v gid="$gid" -v gecos="$dante_gecos" '
		$1 ~ /^[a-z_][a-z0-9_-]*$/ && length($1) <= 32 &&
		$3 ~ /^[1-9][0-9]*$/ && $4 == gid && $5 == gecos &&
		$6 == "/var/empty" && $7 == shell { print $1 }' /etc/passwd
}

dante_login_disabled() {
	[ ! -e "$dante_shell" ] || return 1
	[ ! -r /etc/shells ] || ! awk -v shell="$dante_shell" '$1 == shell { found = 1 } END { exit !found }' /etc/shells
}

dante_available_users() {
	dante_login_disabled || return 1
	local logins users
	logins="$(dante_luci_users)"
	users="$(dante_managed_users)" || return 1
	awk -F: -v users="$users" -v logins="$logins" '
		BEGIN {
			split(users, names, "\n"); for (i in names) allowed[names[i]] = 1
			split(logins, names, "\n"); for (i in names) delete allowed[names[i]]
		}
		$1 in allowed && $2 ~ /^\$6\$/ { print $1 }' /etc/shadow
}

dante_luci_users() {
	uci -q show rpcd | awk -F "'" '
		$1 ~ /\.username=$/ { print $2 }
		$1 ~ /\.password=$/ && $2 ~ /^\$p\$/ { print substr($2, 4) }'
}
