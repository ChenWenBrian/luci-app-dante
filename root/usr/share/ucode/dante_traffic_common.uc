'use strict';

import * as fs from 'fs';

export const traffic_directory = '/tmp/luci-app-dante/traffic-v2';

export function private_dir(path) {
	if (!fs.lstat(path))
		fs.mkdir(path, 0700);
	const info = fs.lstat(path);
	return info?.type == 'directory' && info.uid == 0 && !info.perm.group_write && !info.perm.other_write;
};

export function valid_id(value) {
	return type(value) == 'string' && match(value, /^[a-f0-9]{32}$/);
};

export function new_id() {
	const id = replace(trim(fs.readfile('/proc/sys/kernel/random/uuid') ?? ''), /-/g, '');
	return valid_id(id) ? id : null;
};

export function read_json(path, fallback) {
	const raw = fs.readfile(path);
	return raw == null ? fallback : json(raw);
};

export function write_atomic(path, data) {
	const temporary = path + '.new';
	if (fs.writefile(temporary, data) != length(data) || !fs.rename(temporary, path)) {
		fs.unlink(temporary);
		return false;
	}
	return true;
};

export function uptime() {
	return +split(trim(fs.readfile('/proc/uptime') ?? '0'), ' ')[0];
};

export function magnitude(value) {
	return max(value, -value);
};

// Work with decimal strings throughout, including unsigned kernel values and totals.
export function decimal_compare(a, b) {
	return length(a) - length(b) || (a < b ? -1 : a != b ? 1 : 0);
};

export function decimal_math(a, b, sign) {
	let result = '', carry = 0;
	for (let i = length(a) - 1, j = length(b) - 1; i >= 0 || j >= 0 || carry > 0; i--, j--) {
		const value = (i >= 0 ? +substr(a, i, 1) : 0) + (j >= 0 ? sign * +substr(b, j, 1) : 0) + carry;
		carry = value < 0 ? -1 : value >= 10 ? 1 : 0;
		result = ((value + 10) % 10) + result;
	}
	return ltrim(result, '0') || '0';
};

export function date_label(stamp, clock) {
	const t = localtime(stamp);
	const day = sprintf('%04d-%02d-%02d', t.year, t.mon, t.mday);
	return clock ? sprintf('%s %02d:%02d', day, t.hour, t.min) : day;
};

export function day_start(stamp, days_back) {
	const t = localtime(stamp);
	return timelocal({ year: t.year, mon: t.mon, mday: t.mday - days_back, isdst: -1 });
};

export function offset(stamp) {
	return timegm(localtime(stamp)) - stamp;
};

export function local_stamp(value, latest) {
	const parts = type(value) == 'string' && match(value, /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})$/);
	if (!parts)
		return null;
	const nominal = timegm({ year: +parts[1], mon: +parts[2], mday: +parts[3], hour: +parts[4], min: +parts[5] });
	let result = null;
	// Compare round trips around changes in the local offset. A skipped time has
	// no match. Repeated times use the first start and the last end.
	for (let delta in [ -172800, -86400, 0, 86400, 172800 ]) {
		const candidate = nominal - offset(nominal + delta);
		if (replace(date_label(candidate, true), ' ', 'T') == value)
			result = result == null ? candidate : latest ? max(result, candidate) : min(result, candidate);
	}
	return result;
};

export function hour_start(stamp) {
	const t = localtime(stamp);
	let start = stamp - t.min * 60 - t.sec;
	const current_offset = offset(stamp);
	// A partial-hour DST transition can make the nominal hour start nonexistent.
	while (start < stamp && offset(start) != current_offset)
		start += 60;
	return start;
};

export function hour_end(start) {
	const nominal = start + (60 - localtime(start).min) * 60;
	if (hour_start(nominal - 1) == start)
		return nominal;
	let end = start + 60;
	while (hour_start(end) == start)
		end += 60;
	return end;
};
