'use strict';

import * as fs from 'fs';
import { new_id, private_dir, traffic_directory } from 'dante_traffic_common';

const table = 'inet dante_traffic';
const nft_file = traffic_directory + '/nft-' + (+fs.readlink('/proc/self'));
const nft_error = nft_file + '.error';
let last_nft_error = '';
export const directions = [ 'input', 'output' ];

function nft_json(command) {
	const fd = fs.popen('/usr/sbin/nft -j list ' + command + ' 2>/dev/null');
	if (!fd)
		return null;
	const raw = fd.read('all');
	if (fd.close() || !raw)
		return null;
	// Keep the full unsigned kernel value even on runtimes with signed integers.
	try {
		return json(replace(raw, /("bytes"[ \t]*:[ \t]*)([0-9]+)/g, '$1"$2"')).nftables;
	}
	catch (error) {
		return null;
	}
}

function apply_batch(batch, check, quiet) {
	last_nft_error = '';
	if (!private_dir('/tmp/luci-app-dante') || !private_dir(traffic_directory))
		return 'storage_error';
	if (fs.writefile(nft_file, batch) != length(batch)) {
		fs.unlink(nft_file);
		return 'storage_error';
	}
	const status = system('/usr/sbin/nft ' + (check ? '-c ' : '') + '-f ' + nft_file + ' 2>' + nft_error);
	last_nft_error = trim(fs.readfile(nft_error) ?? '');
	fs.unlink(nft_file);
	fs.unlink(nft_error);
	if (status) {
		if (!quiet)
			warn(last_nft_error || 'nft failed', '\n');
		return 'rules_failed';
	}
	return null;
}

export function cgroup_path(pid) {
	const entry = match(trim(fs.readfile('/proc/' + pid + '/cgroup') ?? ''), /^0::\/([A-Za-z0-9_\/.\-]+)$/);
	return entry ? entry[1] : null;
};

function socket_match(path) {
	return sprintf('socket cgroupv2 level %d %J', length(split(path, '/')), path);
}

function tcp_match(listener, direction, conntrack) {
	const input = direction == 'input';
	const address = listener.address == '0.0.0.0' || listener.address == '::' ?
		'meta nfproto ' + (listener.family == 'ip' ? 'ipv4' : 'ipv6') :
		listener.family + (input ? ' daddr ' : ' saddr ') + listener.address;
	return address + (input ? ' tcp dport ' : ' tcp sport ') + listener.port +
		(conntrack ? ' ct direction ' + (input ? 'original' : 'reply') + ' ct state { new, established }' : '');
}

const probe_detail = () => substr(split(last_nft_error, '\n')[0] ?? '', 0, 220);

export function probe(mode) {
	if (!nft_json('tables'))
		return { error: 'no_nft_json' };
	if (mode == 'tcp') {
		const batch = 'create table inet dante_traffic_probe\n' +
			'add counter inet dante_traffic_probe bytes_test\n' +
			'add chain inet dante_traffic_probe input { type filter hook input priority 10; policy accept; }\n' +
			'add chain inet dante_traffic_probe output { type filter hook output priority 10; policy accept; }\n';
		const test = (conntrack) => apply_batch(batch + join('', map(directions, (direction) =>
			'add rule inet dante_traffic_probe ' + direction + ' ' +
			tcp_match({ family: 'ip', address: '127.0.0.1', port: 1080 }, direction, conntrack) +
			' counter name bytes_test return\n')), true, true);
		const error = test(false);
		if (error)
			return { error: error == 'rules_failed' ? 'no_tcp_counter' : error, detail: probe_detail() };
		return { conntrack: !test(true) };
	}
	if (!fs.stat('/sys/fs/cgroup/cgroup.controllers'))
		return { error: 'no_cgroup2' };
	const own = cgroup_path('self') ?? (fs.stat('/sys/fs/cgroup/services') ? 'services' : null);
	if (!own)
		return { error: 'no_cgroup' };
	const batch = 'create table inet dante_traffic_probe\n' +
		'add chain inet dante_traffic_probe check_socket\n' +
		'add rule inet dante_traffic_probe check_socket meta l4proto { tcp, udp } ' + socket_match(own) + '\n';
	const error = apply_batch(batch, true, true);
	return { error: error == 'rules_failed' &&
		match(last_nft_error, /No such file or directory|Operation not supported|No such device|Invalid argument/) ?
		'no_socket' : error, detail: error ? probe_detail() : null };
};

export function valid_zone(name) {
	return type(name) == 'string' && match(name, /^[A-Za-z0-9_]{1,64}$/);
};

export function valid_device(name) {
	return type(name) == 'string' && match(name, /^[A-Za-z0-9_.:\-]{1,15}$/) && name != '.' && name != '..';
};

export function valid_network(name) {
	return type(name) == 'string' && match(name, /^[A-Za-z0-9_\-]{1,64}$/);
};

function nft_address(value, proto) {
	const pattern = proto == 'ip' ? /^[0-9.]{7,15}$/ : /^[a-fA-F0-9:.]{2,45}$/;
	return type(value) == 'string' && match(value, pattern) ? value : null;
}

function nft_value(value, kind, proto) {
	if (type(value) == 'object' && length(keys(value)) == 1 && type(value.set) == 'array') {
		const elements = map(value.set, (item) => type(item) != 'object' || !item.set ? nft_value(item, kind, proto) : null);
		return length(elements) && index(elements, null) < 0 ? '{ ' + join(', ', elements) + ' }' : null;
	}
	if (kind == 'device')
		return valid_device(value) || (type(value) == 'string' && match(value, /^[A-Za-z0-9_.:\-]{0,14}\*$/)) ? sprintf('%J', value) : null;
	if (kind == 'family')
		return value == 'ipv4' || value == 'ipv6' ? value : null;
	if (type(value) == 'object' && length(keys(value)) == 1 && type(value.prefix) == 'object') {
		const addr = nft_address(value.prefix.addr, proto);
		const bits = value.prefix.len;
		return addr && type(bits) == 'int' && bits >= 0 && bits <= (proto == 'ip' ? 32 : 128) ? addr + '/' + bits : null;
	}
	return nft_address(value, proto);
}

function predicate(expr, direction) {
	const rule = expr.match;
	if (length(keys(expr)) != 1 || type(rule) != 'object' || index([ '==', '!=', 'in' ], rule.op) < 0)
		return null;
	const dev = direction == 'input' ? 'iifname' : 'oifname';
	const addr = direction == 'input' ? 'saddr' : 'daddr';
	let left = rule.left, mask = null;
	if (type(left?.['&']) == 'array' && length(left['&']) == 2) {
		mask = left['&'][1];
		left = left['&'][0];
	}
	if (type(left) != 'object' || length(keys(left)) != 1)
		return null;
	const op = rule.op == '!=' ? ' != ' : mask != null ? ' == ' : ' ';
	let kind, proto, field;
	if (left?.meta?.key == dev && mask == null) {
		kind = 'device';
		field = dev;
	}
	else if (left?.meta?.key == 'nfproto' && mask == null) {
		kind = 'family';
		field = 'meta nfproto';
	}
	else if (left?.payload?.field == addr && index([ 'ip', 'ip6' ], left.payload.protocol) >= 0) {
		kind = 'address';
		proto = left.payload.protocol;
		field = proto + ' ' + addr;
		if (mask != null) {
			const validated = nft_address(mask, proto);
			if (!validated)
				return null;
			field += ' & ' + validated;
		}
	}
	else {
		return null;
	}
	const value = nft_value(rule.right, kind, proto);
	if (value == null)
		return null;
	const exact = type(rule.right) == 'object' ? rule.right.set : [ rule.right ];
	return { text: field + op + value, devices: kind == 'device' && rule.op != '!=' &&
		type(exact) == 'array' && !length(filter(exact, (device) => !valid_device(device))) ? exact : null };
}

// Translate the firewall4-generated dispatch runs in the two base chains. The
// only syntax sent to nft is emitted by the allowlisted predicate serializer.
export function zone_rules(snapshot, zone) {
	const result = { input: [], output: [] };
	for (let direction in directions) {
		const target = direction + '_' + zone;
		const base = filter(snapshot, (entry) => entry.chain?.name == direction &&
			entry.chain.hook == direction && entry.chain.type == 'filter');
		const chain = filter(snapshot, (entry) => entry.chain?.name == target && !entry.chain.hook);
		if (!length(base) || !length(chain))
			continue;
		const flow_marker = direction == 'input' ? '!fw4: Handle inbound flows' : '!fw4: Handle outbound flows';
		let dispatch = false;
		for (let entry in snapshot) {
			const rule = entry.rule;
			if (rule?.chain != direction || type(rule.expr) != 'array' || !length(rule.expr))
				continue;
			const verdict = rule.expr[length(rule.expr) - 1];
			if (rule.comment == flow_marker)
				dispatch = true;
			if (!dispatch)
				continue;
			if (length(rule.expr) == 1 && verdict?.jump?.target == 'handle_reject')
				break;
			const prefix = '!fw4: Handle ' + zone + ' ';
			if (verdict?.jump?.target != target || index([
				prefix + direction + ' traffic',
				prefix + 'IPv4/IPv6 ' + direction + ' traffic',
				prefix + 'IPv4 ' + direction + ' traffic',
				prefix + 'IPv6 ' + direction + ' traffic'
			], rule.comment) < 0)
				continue;
			const matches = map(slice(rule.expr, 0, -1), (expr) => predicate(expr, direction));
			if (index(matches, null) >= 0)
				return { error: 'unsupported_zone' };
			push(result[direction], matches);
		}
	}
	return length(result.input) && length(result.output) ? result : { error: 'inactive_zone' };
};

export function resolve_scope(settings, selections) {
	const all = !length(settings.zones) && !length(settings.devices);
	const resolved = { input: [], output: [], unavailable: [], effective: [], all };
	const networks = selections.networks;
	const predicates = { input: [], output: [] };
	const devices = {};
	if (all)
		return resolved;

	for (let choice in settings.devices) {
		const device = substr(choice, 0, 1) == '@' ? networks[substr(choice, 1)] : choice;
		if (!valid_device(device) || !selections.devices[device])
			push(resolved.unavailable, { kind: 'device', name: choice, reason: 'inactive_device' });
		else {
			devices[device] = true;
			push(resolved.effective, { kind: 'device', name: choice, device });
		}
	}
	const snapshot = length(settings.zones) ? nft_json('table inet fw4') : null;
	for (let zone in settings.zones) {
		const parsed = selections.zones[zone] && snapshot ? zone_rules(snapshot, zone) : { error: 'inactive_zone' };
		if (parsed.error)
			push(resolved.unavailable, { kind: 'zone', name: zone, reason: parsed.error });
		else {
			push(resolved.effective, { kind: 'zone', name: zone });
			for (let direction in directions)
				for (let matches in parsed[direction])
					push(predicates[direction], matches);
		}
	}
	for (let direction in directions) {
		const names = { ...devices };
		for (let matches in predicates[direction]) {
			if (length(matches) == 1 && matches[0].devices) {
				for (let device in matches[0].devices)
					names[device] = true;
			}
			else {
				push(resolved[direction], join(' ', map(matches, (expr) => expr.text)));
			}
		}
		const members = sort(keys(names));
		if (length(members)) {
			const field = direction == 'input' ? 'iifname' : 'oifname';
			unshift(resolved[direction], field + ' { ' + join(', ', map(members, (name) => sprintf('%J', name))) + ' }');
		}
	}
	return resolved;
};

export function counter_name(revision, id, index) {
	return (index == 0 ? 'rx_' : 'tx_') + revision + '_' + id;
};

function read_counters(entries) {
	if (!entries)
		return null;
	const values = {};
	let epoch = null;
	for (let entry in entries) {
		const counter = entry.counter;
		if (type(counter?.bytes) != 'string')
			continue;
		if (match(counter.name, /^generation_[a-f0-9]{32}$/))
			epoch = counter.name;
		values[counter.name] = counter.bytes;
	}
	return { epoch, values };
}

export function counter_snapshot() {
	return read_counters(nft_json('counters table ' + table));
};

export function remove_rules() {
	const tables = nft_json('tables');
	if (!tables)
		return { error: 'no_nft_json' };
	if (!length(filter(tables, (entry) => entry.table?.family == 'inet' && entry.table?.name == 'dante_traffic')))
		return {};
	const error = apply_batch('delete table ' + table + '\n', false);
	return error ? { error, diagnostic: probe_detail() } : {};
};

export function reconcile(scope, live, revision, previous) {
	const snapshot = nft_json('table ' + table);
	const counters = read_counters(snapshot);
	const counter_values = counters?.values ?? {};
	const chains = [ 'input', 'output', 'scope_input', 'scope_output', 'count_input', 'count_output' ];
	const selected = { input: scope.all ? [''] : scope.input, output: scope.all ? [''] : scope.output };
	const installed = {};
	for (let entry in snapshot ?? []) {
		if (entry.chain)
			installed[entry.chain.name] = 0;
		if (entry.rule)
			installed[entry.rule.chain] = (installed[entry.rule.chain] ?? 0) + 1;
	}
	const ids = sort(keys(live));
	const expected = {};
	const chain_signature = {};
	const membership = sprintf('%J', [revision, map(ids, (id) => [id, live[id]])]);
	for (let direction in directions) {
		expected[direction] = 1;
		expected['scope_' + direction] = length(selected[direction]);
		expected['count_' + direction] = 0;
		for (let id in ids)
			expected['count_' + direction] += length(live[id].listeners ?? [null]);
		chain_signature[direction] = direction;
		chain_signature['scope_' + direction] = sprintf('%J', selected[direction]);
		chain_signature['count_' + direction] = membership;
	}
	const change = {};
	let disrupted = previous != null && previous.epoch != counters?.epoch;
	for (let chain in chains) {
		const intact = previous != null && previous.chain_signature[chain] == chain_signature[chain] &&
			previous.epoch == counters?.epoch;
		change[chain] = !intact || installed[chain] != expected[chain];
		if (intact && installed[chain] != expected[chain])
			disrupted = true;
	}
	for (let i = 0; i < length(directions); i++) {
		for (let id in ids) {
			if (counter_values[counter_name(revision, id, i)] == null) {
				const chain = 'count_' + directions[i];
				disrupted ||= !change[chain];
				change[chain] = true;
			}
		}
	}
	if (counters?.epoch && !length(filter(values(change), (value) => value)))
		return { unchanged: true, chain_signature, epoch: counters.epoch };

	const generation = new_id();
	if (!generation)
		return { error: 'storage_error' };
	const epoch = counters?.epoch ?? 'generation_' + generation;
	const commands = [];
	if (snapshot == null)
		push(commands, 'add table ' + table);
	if (!counters?.epoch)
		push(commands, 'add counter ' + table + ' ' + epoch);
	for (let name in chains) {
		if (!change[name])
			continue;
		if (installed[name] != null)
			push(commands, 'flush chain ' + table + ' ' + name);
		else {
			const hook = index(directions, name) >= 0 ? ' { type filter hook ' + name + ' priority 10; policy accept; }' : '';
			push(commands, 'add chain ' + table + ' ' + name + hook);
		}
	}
	for (let i = 0; i < length(directions); i++) {
		const direction = directions[i];
		if (change[direction])
			push(commands, 'add rule ' + table + ' ' + direction + ' meta l4proto { tcp, udp } jump scope_' + direction);
		if (change['scope_' + direction])
			for (let condition in selected[direction])
				push(commands, 'add rule ' + table + ' scope_' + direction + ' ' + condition + ' goto count_' + direction);
		if (!change['count_' + direction])
			continue;
		for (let id in ids) {
			const counter = counter_name(revision, id, i);
			if (counter_values[counter] == null)
				push(commands, 'add counter ' + table + ' ' + counter);
			const matches = live[id].listeners ? map(live[id].listeners, (listener) => tcp_match(listener, direction, live[id].conntrack)) :
				[socket_match(live[id].path)];
			for (let condition in matches)
				push(commands, 'add rule ' + table + ' count_' + direction + ' ' + condition + ' counter name ' + counter + ' return');
		}
	}
	const batch = join('\n', commands) + '\n';
	const error = apply_batch(batch, true) || apply_batch(batch, false);
	return error ? { error, detail: probe_detail() } : { chain_signature, epoch, previous_counters: counters, disrupted };
};

export function reap_counters(revisions, configured) {
	const snapshot = counter_snapshot();
	const commands = [];
	for (let name in keys(snapshot?.values ?? {})) {
		const parts = match(name, /^(rx|tx)_(([a-f0-9]{32}|initial)(_tcp|_tcp_all)?)_([a-f0-9]{32})$/);
		if (parts && (index(revisions, parts[2]) < 0 || !configured[parts[5]]))
			push(commands, 'delete counter ' + table + ' ' + name);
	}
	return !length(commands) || !apply_batch(join('\n', commands) + '\n', false);
};
