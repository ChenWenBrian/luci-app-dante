'use strict';

import * as fs from 'fs';

const little_endian = substr(fs.readfile('/proc/self/exe', 6) ?? '', 5, 1) == '\x01';

function decode_address(hex) {
	const bytes = [];
	// procfs prints each 32-bit address word in host byte order.
	for (let word = 0; word < length(hex); word += 8)
		for (let byte = 0; byte < 4; byte++)
			push(bytes, int(substr(hex, word + 2 * (little_endian ? 3 - byte : byte), 2), 16));
	return arrtoip(bytes);
}

export function tcp_listeners() {
	const ports = {};
	for (let family in ['ip', 'ip6']) {
		const file = fs.open('/proc/net/' + (family == 'ip' ? 'tcp' : 'tcp6'), 'r');
		if (!file)
			continue;
		for (let line = file.read('line'); line != null; line = file.read('line')) {
			const fields = split(trim(line), /[ \t]+/);
			if (fields[3] != '0A' || !match(fields[9] ?? '', /^[1-9][0-9]*$/))
				continue;
			const endpoint = match(fields[1], /^([0-9A-F]{8}|[0-9A-F]{32}):([0-9A-F]{4})$/);
			if (!endpoint)
				continue;
			const address = decode_address(endpoint[1]), port = int(endpoint[2], 16);
			const entries = ports[port] ??= [];
			push(entries, { address, port, family, inode: fields[9] });
		}
		file.close();
	}
	return ports;
};

function overlaps(a, b) {
	return a.family == b.family &&
		(a.address == b.address || index(['0.0.0.0', '::'], a.address) >= 0 ||
			index(['0.0.0.0', '::'], b.address) >= 0);
}

export function instance_listeners(pid, bind, port, ports) {
	const address = bind == 'any' ? null : arrtoip(iptoarr(bind));
	if (bind != 'any' && !address)
		return { error: 'unverified_listener' };
	const sockets = {};
	const fdpath = '/proc/' + pid + '/fd/';
	for (let fd in fs.lsdir(fdpath) ?? []) {
		const socket = match(fs.readlink(fdpath + fd) ?? '', /^socket:\[([0-9]+)\]$/);
		if (socket)
			sockets[socket[1]] = true;
	}
	const entries = ports[port] ?? [];
	const owned = filter(entries, (entry) => sockets[entry.inode] &&
		(address == null ? index(['0.0.0.0', '::'], entry.address) >= 0 : entry.address == address));
	if (!length(owned))
		return { error: 'unverified_listener' };
	for (let entry in owned)
		for (let other in entries)
			if (!sockets[other.inode] && overlaps(entry, other))
				return { error: 'ambiguous_listener' };
	const unique = {};
	for (let entry in owned)
		unique[entry.family + '/' + entry.address] = { family: entry.family, address: entry.address, port };
	return { listeners: map(sort(keys(unique)), (key) => unique[key]),
		inode: pid + ':' + join(',', sort(map(owned, (entry) => entry.inode))) };
};
