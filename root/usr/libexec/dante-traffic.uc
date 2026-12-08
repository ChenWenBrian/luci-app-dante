'use strict';

import * as fs from 'fs';
import * as loop from 'uloop';
import { connect } from 'ubus';
import { cursor } from 'uci';
import { date_label, hour_end, hour_start, local_stamp, magnitude, new_id, offset, read_json,
	uptime, valid_id, write_atomic } from 'dante_traffic_common';
import { cgroup_path, counter_name, counter_snapshot, probe, reap_counters, reconcile, remove_rules,
	resolve_scope, valid_device, valid_network, valid_zone } from 'dante_traffic_nft';
import { discard_other_scopes, maintain, observe, open_store, query } from 'dante_traffic_history';
import { instance_listeners, tcp_listeners } from 'dante_traffic_listeners';

const directory = '/tmp/luci-app-dante/traffic';
const config_file = '/etc/config/dante_traffic';
const switching = directory + '/switch.json';
const worker_pid = +(fs.readlink('/proc/self') ?? 0);
const modes = ['cgroup', 'tcp'];
// Pre-1.4.6 TCP history may have used the saved process filters.
const revision_for = (config, mode) => config.scope_revision +
	(mode == 'tcp' ? (config.tcp_all ? '_tcp_all' : '_tcp') : '');
const revisions_for = (config) => [config.scope_revision, config.scope_revision + '_tcp',
	revision_for(config, 'tcp')];
const other_mode = (mode) => mode == 'tcp' ? 'cgroup' : 'tcp';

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
	const zones = normalized(filter(list(section.zones), valid_zone));
	const devices = normalized(filter(list(section.devices), valid_selection));
	return {
		mode: section.mode == 'tcp' ? 'tcp' : 'cgroup',
		enabled: section.enabled != '0',
		zones, devices,
		tcp_all: section.tcp_all == null ? !!(length(zones) || length(devices)) : section.tcp_all == '1',
		minute_retention_days: retention(section.minute_retention_days, 7),
		hour_retention_days: retention(section.hour_retention_days, 30),
		scope_revision: valid_id(section.scope_revision) ? section.scope_revision : 'initial',
		settings_revision: valid_id(section.settings_revision) ? section.settings_revision : 'initial',
		last_request: valid_id(section.last_request) ? section.last_request : null,
		last_clear_request: valid_id(section.last_clear_request) ? section.last_clear_request : null,
		last_stop_request: valid_id(section.last_stop_request) ? section.last_stop_request : null
	};
}

function commit_settings(settings) {
	const lines = [ "config traffic 'global'", "\toption enabled '" + (settings.enabled ? '1' : '0') + "'" ];
	push(lines, "\toption tcp_all '" + (settings.tcp_all ? '1' : '0') + "'");
	for (let key in [ 'mode', 'minute_retention_days', 'hour_retention_days', 'scope_revision', 'settings_revision',
		'last_request', 'last_clear_request', 'last_stop_request' ])
		if (settings[key] != null)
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

function instances(bus, mode, conntrack) {
	const counts = {};
	const items = {};
	const bindings = {};
	config_cursor().foreach('dante', 'socks', (section) => {
		const id = valid_id(section.traffic_id) ? section.traffic_id : null;
		items[section['.name']] = { id, state: id ? 'waiting' : 'invalid_id' };
		bindings[section['.name']] = { bind: section.bind ?? 'any', port: +(section.port ?? 1080) };
		if (id)
			counts[id] = (counts[id] ?? 0) + 1;
	});
	const service = bus.call('service', 'list', { name: 'dante' });
	const running = service?.dante?.instances ?? {};
	const live = {};
	const ports = mode == 'tcp' ? tcp_listeners() : null;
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
		const executable = fs.readlink('/proc/' + pid + '/exe');
		const sockd = executable && match(executable, /\/sockd( \(deleted\))?$/);
		if (mode == 'tcp') {
			const binding = bindings[name];
			const listener = sockd ? instance_listeners(pid, binding.bind, binding.port, ports) : { error: 'unverified_listener' };
			item.state = listener.error ?? 'running';
			if (!listener.error)
				live[item.id] = { ...listener, conntrack };
			continue;
		}
		const path = cgroup_path(pid);
		const expected = 'services/dante/' + name;
		const group = path == expected ? fs.stat('/sys/fs/cgroup/' + expected) : null;
		if (!group || !sockd) {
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

function scope_for(config, choices) {
	return resolve_scope(config.mode == 'tcp' ? { zones: [], devices: [] } : config, choices);
}

function existing_store(revision) {
	return fs.lstat(directory + '/scope-' + revision) ? open_store(revision) : null;
}

const has_baseline = (target) => length(filter(values(target?.state.series ?? {}), (item) => item.baseline)) > 0;

loop.init();
const bus = connect();
if (!bus)
	die('Cannot connect to ubus');

let settings = load_settings();
let store = null;
let initialized = false;
let selected = null, mode = null;
let reported_probe = null;
let capability = 'starting';
let storage_error = null;
let rules_error = null;
let cleanup_error = false;
let available = { zones: {}, devices: {}, networks: {} };
let scope = { effective: [], unavailable: [], all: false, input: [], output: [] };
let configured = { items: {}, live: {} };
let plan = null;
let active = {};
let collecting_since = null;
let reset_counters = false;
let force_gap = read_json(switching, {}).from == settings.scope_revision;
let range_check = 0, house_hour = null, maintenance_at = 0;
let refresh_timer, sample_timer;

function is_available(value) {
	return value.all || length(value.effective) > 0;
}

function state_code() {
	return storage_error || rules_error || (!settings.enabled ? 'disabled' : capability) || (!is_available(scope) ? 'scope_unavailable' :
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
	const collecting = settings.enabled && !!length(keys(active));
	return {
		zones: settings.zones, devices: settings.devices,
		minute_retention_days: settings.minute_retention_days, hour_retention_days: settings.hour_retention_days,
		scope_revision: settings.scope_revision, settings_revision: settings.settings_revision,
		mode, requested_mode: settings.mode, enabled: settings.enabled, tcp_conntrack: selected?.conntrack,
		collecting, worker_pid: worker_pid || null,
		collection_uptime: collecting && collecting_since != null ? max(0, int(uptime() - collecting_since)) : null,
		diagnostic: selected?.error ? selected.detail : rules_error ? selected?.rules_detail : null,
		state: state_code(), capability, cleanup_error, effective: scope.effective, unavailable: scope.unavailable,
		choices: { zones: sort(keys(available.zones)), devices: sort(keys(available.devices)),
			interfaces: sort(keys(available.networks)) },
		...clock()
	};
}

function check_mode(args) {
	if (index(modes, args.mode) < 0)
		return { error: 'invalid_settings' };
	if (!initialized && !open_store(settings.scope_revision))
		return { error: 'storage_error' };
	try {
		return probe(args.mode);
	}
	catch (error) {
		return { error: 'probe_failed' };
	}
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
		started: store?.state.started, scope_revision: settings.scope_revision, mode, ...clock() };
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
	return { ...result, ...clock(), state: state_code(), mode,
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
	const inactive = existing_store(revision_for(settings, other_mode(mode)));
	const history_clean = history_ok && (!inactive || maintain(inactive, settings, now, ids));
	storage_error = history_clean ? null : 'storage_error';
	house_hour = hour;
	maintenance_at = uptime() + (history_clean ? 900 : 60);
	const revisions = revisions_for(settings);
	const files_ok = discard_other_scopes(revisions);
	const counters_ok = rules_error ? true : reap_counters(revisions, ids);
	cleanup_error = !files_ok || !counters_ok;
}

function observation(target, snapshot, live, stamp, options) {
	const ok = target && observe(target, snapshot, live, stamp, uptime(), options);
	storage_error = ok ? null : 'storage_error';
	return ok;
}

function detach_rules() {
	const snapshot = counter_snapshot();
	const result = remove_rules();
	if (result.error)
		return result;
	active = {};
	collecting_since = null;
	plan = null;
	if (has_baseline(store) && !observation(store, snapshot, {}, time(), {}))
		return { error: 'storage_error' };
	return {};
}

function refresh(full, keep_probe) {
	const now = uptime();
	const first = !initialized;
	if (first) {
		initialized = open_store(settings.scope_revision) != null;
		if (!initialized) {
			storage_error = 'storage_error';
			return;
		}
	}
	if (full || now >= range_check) {
		available = selections(bus);
		scope = scope_for(settings, available);
		if (settings.enabled && (!selected || (!keep_probe && (full || rules_error)))) {
			selected = { mode: settings.mode, ...probe(settings.mode) };
			const failure = selected.error ? join(' · ', [settings.mode, selected.error, selected.detail ?? '']) : null;
			if (failure && failure != reported_probe)
				warn('Dante traffic probe: ', failure, '\n');
			reported_probe = failure;
		}
		range_check = now + 30;
	}
	if (!settings.enabled) {
		configured = instances(bus, settings.mode, false);
		store ??= open_store(revision_for(settings, settings.mode));
		mode = settings.mode;
		capability = null;
		selected = null;
		if (first || full || rules_error) {
			const result = detach_rules();
			rules_error = result.error;
		}
		return;
	}
	const revision = revision_for(settings, selected.mode);
	const target = store?.revision == revision ? store : open_store(revision);
	if (!target) {
		storage_error = 'storage_error';
		return;
	}
	configured = instances(bus, selected.mode, selected.conntrack);
	capability = selected.error;
	// An unsupported backend needs no base chains or counters of its own.
	if (capability && !counter_snapshot()?.epoch) {
		store = target;
		mode = selected.mode;
		active = {};
		collecting_since = null;
		plan = null;
		rules_error = null;
		storage_error = null;
		return;
	}
	const desired = !selected.error && is_available(scope) ? configured.live : {};
	const result = reconcile(scope, desired, revision, plan);
	rules_error = result.error;
	selected.rules_detail = result.detail;
	if (rules_error) {
		collecting_since = null;
		if (!store || store.revision != revision) {
			store = null;
			mode = null;
			active = {};
			plan = null;
		}
		return;
	}
	if (!result.unchanged) {
		const stamp = time();
		const snapshot = counter_snapshot();
		if (!snapshot?.epoch) {
			rules_error = 'rules_failed';
			return;
		}
		const zero = {};
		for (let id in keys(desired))
			zero[id] = result.previous_counters?.values[counter_name(revision, id, 0)] == null;
		const inactive = existing_store(revision_for(settings, other_mode(selected.mode)));
		if (has_baseline(inactive) && !observation(inactive, snapshot, {}, stamp, { disrupted: true }))
			return;
		const disrupted = force_gap || result.disrupted || (plan && plan.epoch != result.epoch);
		const disrupted_ids = {};
		for (let id in keys(active))
			if (desired[id] && active[id].inode != desired[id].inode)
				disrupted_ids[id] = true;
		if (!observation(target, snapshot, desired, stamp, { zero, disrupted, disrupted_ids }))
			return;
		store = target;
		mode = selected.mode;
		collecting_since = length(keys(desired)) ? (collecting_since ?? uptime()) : null;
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
		length(filter(args.devices, (item) => !valid_selection(item))) ||
		(args.mode && index(modes, args.mode) < 0))
		return { error: 'invalid_settings' };
	const requested = {
		mode: args.mode || settings.mode,
		zones: normalized(args.mode == 'tcp' ? settings.zones : args.zones),
		devices: normalized(args.mode == 'tcp' ? settings.devices : args.devices),
		minute_retention_days: retention(args.minute_retention_days, null),
		hour_retention_days: retention(args.hour_retention_days, null)
	};
	if (!requested.minute_retention_days || !requested.hour_retention_days)
		return { error: 'invalid_retention' };
	if (args.request_id == settings.last_request)
		return get_scope();
	if (args.settings_revision != settings.settings_revision)
		return { error: 'revision_conflict' };
	if (!initialized)
		return { error: 'storage_error' };
	const next = { ...settings, ...requested, enabled: true,
		settings_revision: new_id(), last_request: args.request_id };
	if (!next.scope_revision || !next.settings_revision)
		return { error: 'storage_error' };
	available = selections(bus);
	for (let zone in next.zones)
		if (!available.zones[zone] && index(settings.zones, zone) < 0)
			return { error: 'unknown_selection', selection: zone };
	for (let selected in next.devices) {
		const known = substr(selected, 0, 1) == '@' ? exists(available.networks, substr(selected, 1)) : available.devices[selected];
		if (!known && index(settings.devices, selected) < 0)
			return { error: 'unknown_selection', selection: selected };
	}
	const candidate = scope_for(next, available);
	for (let item in candidate.unavailable)
		if (item.reason == 'unsupported_zone')
			return { error: item.reason, selection: item.name };
	const next_choice = { mode: next.mode, ...probe(next.mode) };
	if (next_choice.error)
		return { error: next_choice.error, diagnostic: next_choice.detail, dependency: true };
	const detached = detach_rules();
	if (detached.error) {
		refresh(true);
		return detached;
	}
	if (!commit_settings(next)) {
		cleanup_error = !discard_other_scopes(revisions_for(settings));
		refresh(true);
		return { error: 'commit_failed' };
	}
	settings = next;
	refresh(true);
	return get_scope();
}

function stop_collection(args) {
	if (!valid_id(args.request_id))
		return { error: 'invalid_settings' };
	if (args.request_id == settings.last_stop_request)
		return get_scope();
	if (args.settings_revision != settings.settings_revision)
		return { error: 'revision_conflict' };
	const next = { ...settings, enabled: false, settings_revision: new_id(), last_stop_request: args.request_id };
	if (!next.settings_revision)
		return { error: 'storage_error' };
	const detached = detach_rules();
	if (detached.error) {
		refresh(true);
		return detached;
	}
	if (!commit_settings(next)) {
		refresh(true);
		return { error: 'commit_failed' };
	}
	settings = next;
	refresh(true);
	return get_scope();
}

function clear_history(args) {
	if (!valid_id(args.request_id))
		return { error: 'invalid_settings' };
	if (args.request_id == settings.last_clear_request)
		return get_scope();
	if (args.settings_revision != settings.settings_revision)
		return { error: 'revision_conflict' };
	const next = { ...settings, scope_revision: new_id(), settings_revision: new_id(),
		last_clear_request: args.request_id };
	const target = next.scope_revision && next.settings_revision && open_store(revision_for(next, next.mode));
	if (!target)
		return { error: 'storage_error' };
	if (!commit_settings(next)) {
		discard_other_scopes(revisions_for(settings));
		return { error: 'commit_failed' };
	}
	settings = next;
	store = target;
	storage_error = null;
	force_gap = false;
	cleanup_error = !discard_other_scopes(revisions_for(settings));
	maintenance_at = 0;
	// Current rules can keep running until the next refresh assigns new counters.
	// A history reset does not probe the selected backend or touch nftables.
	if (settings.enabled && plan && !capability && !rules_error) {
		reset_counters = true;
		refresh_timer.set(1);
	}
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
	if (reset_counters)
		return;
	const stamp = wall_boundary();
	if (settings.enabled && store && !capability && mode == selected?.mode) {
		const snapshot = counter_snapshot();
		if (!snapshot?.epoch)
			schedule_refresh();
		if (length(keys(active)) || has_baseline(store))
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
	check_mode: { call: endpoint(check_mode), args: { mode: '', ...http_args } },
	get_summary: { call: endpoint(get_summary), args: http_args },
	get_history: { call: endpoint(get_history), args: { ...http_args, id: '', start: 0, end: 0, grain: '',
		start_local: '', end_local: '', preset: 0, compact: false } },
	apply_settings: { call: endpoint(apply_settings), args: { zones: [], devices: [], minute_retention_days: 0,
		hour_retention_days: 0, settings_revision: '', request_id: '', mode: '', ...http_args } },
	clear_history: { call: endpoint(clear_history), args: { settings_revision: '', request_id: '', ...http_args } },
	stop_collection: { call: endpoint(stop_collection), args: { settings_revision: '', request_id: '', ...http_args } }
});
if (!object)
	die('Cannot publish dante-traffic');

refresh_timer = loop.timer(1, () => {
	const keep_probe = reset_counters;
	reset_counters = false;
	guarded(() => refresh(false, keep_probe));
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
