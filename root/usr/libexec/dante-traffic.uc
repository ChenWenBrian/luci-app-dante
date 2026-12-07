'use strict';

import * as fs from 'fs';
import * as loop from 'uloop';
import { connect } from 'ubus';
import { cursor } from 'uci';
import { date_label, hour_end, hour_start, local_stamp, magnitude, new_id, offset, read_json,
	uptime, valid_id, write_atomic } from 'dante_traffic_common';
import { cgroup_path, counter_name, counter_snapshot, probe, reap_counters, reconcile,
	resolve_scope, valid_device, valid_network, valid_zone } from 'dante_traffic_nft';
import { discard_other_scopes, maintain, observe, open_store, query } from 'dante_traffic_history';

const directory = '/tmp/luci-app-dante/traffic';
const config_file = '/etc/config/dante_traffic';
const switching = directory + '/switch.json';

function normalized(value) {
	const items = {};
	for (let item in value)
		items[item] = true;
	return sort(keys(items));
}

function retention(value, fallback) {
	return match('' + value, /^[0-9]{1,10}$/) && +value >= 1 && +value <= 2147483647 ? int(value) : fallback;
}

function list(value) {
	return type(value) == 'array' ? value : type(value) == 'string' ? [value] : [];
}

function valid_selection(item) {
	return type(item) == 'string' && (substr(item, 0, 1) == '@' ? valid_network(substr(item, 1)) : valid_device(item));
}

function config_cursor() {
	return cursor('/etc/config', '/etc/config/.dante-traffic-staging');
}

function load_settings() {
	const section = config_cursor().get_all('dante_traffic', 'global') ?? {};
	return {
		zones: normalized(filter(list(section.zones), valid_zone)),
		devices: normalized(filter(list(section.devices), valid_selection)),
		minute_retention_days: retention(section.minute_retention_days, 7),
		hour_retention_days: retention(section.hour_retention_days, 30),
		scope_revision: valid_id(section.scope_revision) ? section.scope_revision : 'initial',
		settings_revision: valid_id(section.settings_revision) ? section.settings_revision : 'initial',
		last_request: section.last_request
	};
}

function commit_settings(settings) {
	const lines = [ "config traffic 'global'" ];
	for (let key in [ 'minute_retention_days', 'hour_retention_days', 'scope_revision', 'settings_revision', 'last_request' ])
		push(lines, sprintf("\toption %s '%s'", key, settings[key]));
	for (let key in [ 'zones', 'devices' ])
		for (let entry in settings[key])
			push(lines, sprintf("\tlist %s '%s'", key, entry));
	return write_atomic(config_file, join('\n', lines) + '\n');
}

function selections(bus) {
	const result = { zones: {}, devices: {}, networks: {} };
	const config = config_cursor();
	config.foreach('firewall', 'zone', (section) => {
		if (valid_zone(section.name))
			result.zones[section.name] = true;
	});
	config.foreach('network', 'interface', (section) => {
		if (valid_network(section['.name']))
			result.networks[section['.name']] = null;
	});
	for (let device in fs.lsdir('/sys/class/net') ?? [])
		if (valid_device(device))
			result.devices[device] = true;
	for (let item in bus.call('network.interface', 'dump', {})?.interface ?? [])
		if (valid_network(item.interface))
			result.networks[item.interface] = item.up && valid_device(item.l3_device) ? item.l3_device : null;
	return result;
}

function instances(bus) {
	const counts = {};
	const items = {};
	config_cursor().foreach('dante', 'socks', (section) => {
		const id = valid_id(section.traffic_id) ? section.traffic_id : null;
		items[section['.name']] = { id, state: id ? 'waiting' : 'invalid_id' };
		if (id)
			counts[id] = (counts[id] ?? 0) + 1;
	});
	const service = bus.call('service', 'list', { name: 'dante' });
	const running = service?.dante?.instances ?? {};
	const live = {};
	for (let name in keys(items)) {
		const item = items[name];
		const pid = running[name]?.pid;
		if (!item.id)
			continue;
		if (counts[item.id] > 1) {
			item.state = 'duplicate_id';
			continue;
		}
		if (!running[name]?.running || type(pid) != 'int' || pid < 1)
			continue;
		const path = cgroup_path(pid);
		const expected = 'services/dante/' + name;
		const group = path == expected ? fs.stat('/sys/fs/cgroup/' + expected) : null;
		const executable = fs.readlink('/proc/' + pid + '/exe');
		if (!group || !executable || !match(executable, /\/sockd( \(deleted\))?$/)) {
			item.state = 'unverified_cgroup';
			continue;
		}
		item.state = 'running';
		live[item.id] = { path, inode: group.inode };
	}
	return { items, live };
}

function wall_boundary() {
	const now = time();
	return (now + 2) - (now + 2) % 60;
}

function same_list(a, b) {
	return join('\n', a) == join('\n', b);
}

loop.init();
const bus = connect();
if (!bus)
	die('Cannot connect to ubus');

let settings = load_settings();
let store = open_store(settings.scope_revision);
let capability = 'starting';
let storage_error = store ? null : 'storage_error';
let rules_error = null;
let cleanup_error = false;
let available = { zones: {}, devices: {}, networks: {} };
let scope = { effective: [], unavailable: [], all: false, input: [], output: [] };
let configured = { items: {}, live: {} };
let plan = null;
let active = {};
let force_gap = store && fs.stat(switching) != null && read_json(switching, {}).from == settings.scope_revision;
let range_check = 0, house_hour = null, maintenance_at = 0;
let refresh_timer, sample_timer;

function is_available(value) {
	return value.all || length(value.effective) > 0;
}

function state_code() {
	return storage_error || capability || rules_error || (!is_available(scope) ? 'scope_unavailable' :
		length(scope.unavailable) ? 'scope_partial' : !length(keys(active)) ? 'waiting' : 'active');
}

function clock() {
	const now = time();
	const current_hour = hour_start(now);
	let recent_hours = current_hour;
	for (let i = 0; i < 23; i++)
		recent_hours = hour_start(recent_hours - 1);
	let timezone = null;
	config_cursor().foreach('system', 'system', (section) => {
		timezone = section.zonename ?? section.timezone;
		return false;
	});
	return { now, current_hour, recent_hours, offset: offset(now), timezone };
}

function get_scope() {
	return {
		zones: settings.zones, devices: settings.devices,
		minute_retention_days: settings.minute_retention_days, hour_retention_days: settings.hour_retention_days,
		scope_revision: settings.scope_revision, settings_revision: settings.settings_revision,
		state: state_code(), capability, cleanup_error, effective: scope.effective, unavailable: scope.unavailable,
		choices: { zones: sort(keys(available.zones)), devices: sort(keys(available.devices)),
			interfaces: sort(keys(available.networks)) },
		...clock()
	};
}

function get_summary() {
	const today = date_label(time(), false);
	const results = {};
	for (let name in keys(configured.items)) {
		const item = configured.items[name];
		const series = item.state == 'duplicate_id' ? null : store?.state.series[item.id];
		const values = series?.today?.day == today ? series.today.bytes : null;
		results[name] = { ...item, input: values?.[0], output: values?.[1], last_sample: series?.latest };
	}
	return { instances: results, state: state_code(), last_sample: store?.state.last_sample,
		started: store?.state.started, scope_revision: settings.scope_revision, ...clock() };
}

function report_window(args, now) {
	let start = args.start, end = args.end, grain = args.grain;
	const summary = grain == 'summary';
	const current = hour_start(now);
	const next = hour_end(current);
	if (args.preset) {
		if (summary && index([1440, 10080, 43200], args.preset) >= 0) {
			end = next;
			start = current;
			for (let i = 1; i < args.preset / 60; i++)
				start = hour_start(start - 1);
		}
		else if (grain == 'minute' && index([15, 60, 360, 1440, 4320], args.preset) >= 0) {
			end = now - now % 60;
			start = end - args.preset * 60;
		}
		else {
			return null;
		}
	}
	else if (args.start_local != null || args.end_local != null) {
		start = local_stamp(args.start_local, false);
		end = local_stamp(args.end_local, true);
	}
	if (type(start) != 'int' || type(end) != 'int' || start < 0 || start >= end ||
		end > (summary ? next : now + 120) || (summary && (hour_start(start) != start || hour_start(end) != end)))
		return null;
	if (summary)
		grain = end - start >= 48 * 3600 ? 'day' : 'hour';
	return index([ 'minute', 'hour', 'day' ], grain) >= 0 ? { start, end, grain } : null;
}

function get_history(args) {
	const id = args.id, now = time();
	const window = report_window(args, now);
	if (!valid_id(id) || !window)
		return { error: 'invalid_query', scope_revision: settings.scope_revision };
	if (window.grain == 'minute' && window.end - window.start > 72 * 3600)
		return { error: 'minute_range', scope_revision: settings.scope_revision };
	if (!store)
		return { error: 'storage_error', scope_revision: settings.scope_revision };
	const known = index(map(values(configured.items), (item) => item.id), id) >= 0 || store.state.series[id];
	if (!known)
		return { error: 'unknown_instance', scope_revision: settings.scope_revision };
	const result = query(store, settings, id, window.start, window.end, window.grain, now, args.compact);
	return { ...result, ...clock(), state: state_code(),
		start_local: replace(date_label(window.start, true), ' ', 'T'),
		end_local: replace(date_label(window.end, true), ' ', 'T'),
		scope_revision: settings.scope_revision };
}

function housekeeping(now, immediate) {
	if (!store)
		return;
	const hour = hour_start(now);
	if (!immediate && house_hour == hour && uptime() < maintenance_at)
		return;
	const ids = {};
	for (let item in values(configured.items))
		if (item.id)
			ids[item.id] = true;
	const history_ok = maintain(store, settings, now, ids);
	storage_error = history_ok ? null : 'storage_error';
	house_hour = hour;
	maintenance_at = uptime() + (history_ok ? 900 : 60);
	const files_ok = discard_other_scopes(settings.scope_revision);
	const counters_ok = rules_error || capability ? true : reap_counters(settings.scope_revision, ids);
	cleanup_error = !files_ok || !counters_ok;
}

function observation(target, snapshot, live, stamp, options) {
	const ok = target && observe(target, snapshot, live, stamp, uptime(), options);
	storage_error = ok ? null : 'storage_error';
	return ok;
}

function refresh(full) {
	const now = uptime();
	if (!store)
		store = open_store(settings.scope_revision);
	if (!store) {
		storage_error = 'storage_error';
		return;
	}
	if (full || now >= range_check) {
		available = selections(bus);
		scope = resolve_scope(settings, available);
		if (capability)
			capability = probe();
		range_check = now + 30;
	}
	configured = instances(bus);
	if (capability)
		return;
	const desired = is_available(scope) ? configured.live : {};
	const result = reconcile(scope, desired, settings.scope_revision, plan);
	rules_error = result.error;
	if (rules_error)
		return;
	if (!result.unchanged) {
		const stamp = time();
		const snapshot = counter_snapshot();
		if (!snapshot?.epoch) {
			rules_error = 'rules_failed';
			return;
		}
		const zero = {};
		for (let id in keys(desired))
			zero[id] = result.previous_counters?.values[counter_name(settings.scope_revision, id, 0)] == null;
		const disrupted = force_gap || result.disrupted || (plan && plan.epoch != result.epoch);
		const disrupted_ids = {};
		for (let id in keys(active))
			if (desired[id] && active[id].inode != desired[id].inode)
				disrupted_ids[id] = true;
		if (!observation(store, snapshot, desired, stamp, { zero, disrupted, disrupted_ids }))
			return;
		active = desired;
		plan = result;
		force_gap = false;
		if (fs.stat(switching))
			fs.unlink(switching);
	}
}

function apply_settings(args) {
	if (type(args.zones) != 'array' || type(args.devices) != 'array' || !valid_id(args.request_id) ||
		type(args.settings_revision) != 'string' || length(filter(args.zones, (item) => !valid_zone(item))) ||
		length(filter(args.devices, (item) => !valid_selection(item))))
		return { error: 'invalid_settings' };
	const requested = {
		zones: normalized(args.zones), devices: normalized(args.devices),
		minute_retention_days: retention(args.minute_retention_days, null),
		hour_retention_days: retention(args.hour_retention_days, null)
	};
	if (!requested.minute_retention_days || !requested.hour_retention_days)
		return { error: 'invalid_retention' };
	const changed = !same_list(requested.zones, settings.zones) || !same_list(requested.devices, settings.devices);
	const same = !changed && requested.minute_retention_days == settings.minute_retention_days &&
		requested.hour_retention_days == settings.hour_retention_days;
	if (args.request_id == settings.last_request)
		return same ? get_scope() : { error: 'revision_conflict' };
	if (args.settings_revision != settings.settings_revision)
		return { error: 'revision_conflict' };
	if (same)
		return get_scope();
	if (!store)
		return { error: 'storage_error' };
	const next = { ...requested, scope_revision: changed ? new_id() : settings.scope_revision,
		settings_revision: new_id(), last_request: args.request_id };
	if (!next.scope_revision || !next.settings_revision)
		return { error: 'storage_error' };
	if (!changed) {
		if (!commit_settings(next))
			return { error: 'commit_failed' };
		settings = next;
		housekeeping(time(), true);
		return get_scope();
	}
	available = selections(bus);
	for (let zone in next.zones)
		if (!available.zones[zone] && index(settings.zones, zone) < 0)
			return { error: 'unknown_selection', selection: zone };
	for (let selected in next.devices) {
		const known = substr(selected, 0, 1) == '@' ? exists(available.networks, substr(selected, 1)) : available.devices[selected];
		if (!known && index(settings.devices, selected) < 0)
			return { error: 'unknown_selection', selection: selected };
	}
	const candidate = resolve_scope(next, available);
	for (let item in candidate.unavailable)
		if (item.reason == 'unsupported_zone')
			return { error: item.reason, selection: item.name };
	if (capability)
		return { error: capability };
	const next_store = open_store(next.scope_revision);
	if (!next_store || !write_atomic(switching, sprintf('%J', { from: settings.scope_revision, to: next.scope_revision })))
		return { error: 'storage_error' };
	configured = instances(bus);
	const live = is_available(candidate) ? configured.live : {};
	const result = reconcile(candidate, live, next.scope_revision, plan);
	if (result.error) {
		fs.unlink(switching);
		cleanup_error = !discard_other_scopes(settings.scope_revision);
		return { error: result.error };
	}
	const stamp = time();
	const snapshot = counter_snapshot();
	const zero = {};
	for (let id in keys(live))
		zero[id] = true;
	const ready = snapshot?.epoch && observation(next_store, snapshot, live, stamp, { zero });
	const committed = ready && commit_settings(next);
	if (!committed) {
		force_gap = true;
		plan = null;
		refresh(true);
		housekeeping(time(), true);
		return { error: ready ? 'commit_failed' : 'storage_error' };
	}
	settings = next;
	scope = candidate;
	store = next_store;
	plan = result;
	active = live;
	force_gap = false;
	rules_error = null;
	fs.unlink(switching);
	housekeeping(stamp, true);
	return get_scope();
}

function guarded(callback) {
	try {
		return callback();
	}
	catch (error) {
		const frame = error.stacktrace?.[0];
		warn(sprintf('Dante traffic: %s (%s:%s)\n', error, frame?.filename ?? 'worker', frame?.line ?? '?'));
		storage_error = 'storage_error';
		return { error: 'storage_error' };
	}
}

function schedule_refresh() {
	range_check = 0;
	refresh_timer.set(750);
}

let next_sample = 0;
function run_sample() {
	const stamp = wall_boundary();
	if (store && !capability) {
		const snapshot = counter_snapshot();
		if (!snapshot?.epoch)
			schedule_refresh();
		if (length(keys(active)) || length(filter(values(store.state.series), (item) => item.baseline)))
			observation(store, snapshot, active, stamp, { disrupted: force_gap });
	}
	housekeeping(stamp, false);
}

function schedule_sample() {
	const now = uptime();
	const wall = time();
	if (!next_sample || magnitude(next_sample - now) > 3 || magnitude(wall - wall_boundary()) > 3)
		next_sample = now + 60 - wall % 60;
	else
		next_sample += 60;
	sample_timer.set(max(1, int((next_sample - now) * 1000)));
}

const endpoint = (handler) => (req) => req.reply(guarded(() => handler(req.args ?? {})));
// uhttpd adds this argument after enforcing the rpcd ACL, including on reads.
const http_args = { ubus_rpc_session: '' };
const object = bus.publish('dante-traffic', {
	get_scope: { call: endpoint(get_scope), args: http_args },
	get_summary: { call: endpoint(get_summary), args: http_args },
	get_history: { call: endpoint(get_history), args: { ...http_args, id: '', start: 0, end: 0, grain: '',
		start_local: '', end_local: '', preset: 0, compact: false } },
	apply_settings: { call: endpoint(apply_settings), args: { zones: [], devices: [], minute_retention_days: 0,
		hour_retention_days: 0, settings_revision: '', request_id: '', ...http_args } }
});
if (!object)
	die('Cannot publish dante-traffic');

refresh_timer = loop.timer(1, () => {
	guarded(() => refresh(false));
	refresh_timer.set(10000);
});
sample_timer = loop.timer(60000, () => {
	guarded(run_sample);
	schedule_sample();
});
const subscriptions = map([ 'network.interface', 'interface.*', 'network.device', 'firewall.*', 'config.change', 'service.instance.*' ],
	(pattern) => bus.listener(pattern, schedule_refresh));
schedule_sample();
loop.run();
