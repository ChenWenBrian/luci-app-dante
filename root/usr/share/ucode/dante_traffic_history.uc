'use strict';

import * as fs from 'fs';
import { date_label, day_start, decimal_compare, decimal_math, hour_end, hour_start, magnitude, offset,
	private_dir, read_json, traffic_directory as root, write_atomic } from 'dante_traffic_common';
import { counter_name } from 'dante_traffic_nft';

const measured = 0, spread = 1, missing = 2;

const copy = (value) => json(sprintf('%J', value));
const add = (left, right) => [decimal_math(left[0], right[0], 1), decimal_math(left[1], right[1], 1)];
const bytes = (row) => [row[2], row[3]];
const segment = (stamp) => stamp - stamp % 3600;
const filename = (directory, stamp) => directory + '/' + stamp + '.json';

function buckets(directory) {
	return map(filter(fs.lsdir(directory) ?? [], (entry) => match(entry, /^[0-9]+\.json$/)),
		(entry) => +replace(entry, /\.json$/, ''));
}

function write_json(path, value) {
	return write_atomic(path, sprintf('%J', value));
}

// The journal is the commit record for samples. Replaying replacement files is
// idempotent even if the worker stopped after only some files were installed.
function replay(store) {
	const pending = read_json(store.journal, null);
	if (!pending)
		return true;
	for (let hour in keys(pending.minutes)) {
		if (!write_json(filename(store.minutes, +hour), pending.minutes[hour]))
			return false;
	}
	if (!write_json(store.snapshot, pending.state))
		return false;
	store.state = pending.state;
	return fs.unlink(store.journal);
}

export function open_store(revision, readonly) {
	const directory = root + '/scope-' + revision;
	const store = {
		revision,
		directory,
		minutes: directory + '/minute',
		hours: directory + '/hour',
		journal: directory + '/pending.json',
		snapshot: directory + '/snapshot.json'
	};
	if (readonly) {
		store.state = read_json(store.snapshot, { started: null, series: {}, dirty: {} });
		return store;
	}
	for (let path in [ '/tmp/luci-app-dante', root, directory, store.minutes, store.hours ]) {
		if (!private_dir(path))
			return null;
	}
	store.state = read_json(store.snapshot, { started: null, series: {}, dirty: {} });
	return replay(store) ? store : null;
};

export function discard_other_scopes(revisions) {
	let ok = true;
	for (let entry in fs.lsdir(root) ?? []) {
		if (!match(entry, /^scope-([a-f0-9]{32}|initial)(_tcp|_tcp_all)?$/) || index(revisions, substr(entry, 6)) >= 0)
			continue;
		const directory = root + '/' + entry;
		for (let subdir in [ 'minute', 'hour' ]) {
			const path = directory + '/' + subdir;
			for (let file in fs.lsdir(path) ?? [])
				ok = fs.unlink(path + '/' + file) && ok;
			if (fs.stat(path))
				ok = fs.rmdir(path) && ok;
		}
		for (let file in fs.lsdir(directory) ?? []) {
			if (file != 'minute' && file != 'hour')
				ok = fs.unlink(directory + '/' + file) && ok;
		}
		ok = fs.rmdir(directory) && ok;
	}
	return ok;
};

function write_row(store, transaction, id, row) {
	const hour = segment(row[0]);
	const shard = transaction.minutes[hour] ??= read_json(filename(store.minutes, hour), {});
	const records = shard[id] ??= [];
	// Epoch seconds preserve ordering across offset changes and repeated hours.
	// Each raw sample also records the router wall-clock offset at both ends.
	push(records, [ ...row, offset(row[0]), offset(row[1]) ]);
	transaction.state.dirty[hour_start(row[0])] = true;
}

// Observations at rule transitions capture the final values of detached
// counters. New counters can be based at zero at the instant they were installed.
export function observe(store, counters, active, stamp, monotonic, options) {
	if (!replay(store))
		return false;
	const state = copy(store.state);
	const transaction = { state, minutes: {} };
	const series = state.series;
	if (length(keys(active)) && state.started == null)
		state.started = stamp;
	const ids = { ...series, ...active };
	for (let id in keys(ids)) {
		const item = series[id] ??= { total: ['0', '0'] };
		const baseline = item.baseline;
		if (!baseline && !active[id])
			continue;
		const raw = counters ? [counters.values[counter_name(store.revision, id, 0)],
			counters.values[counter_name(store.revision, id, 1)]] : [null, null];
		const valid = raw[0] != null && raw[1] != null;
		const epoch = counters?.epoch;
		if (baseline) {
			const continuous = valid && epoch == baseline.epoch &&
				decimal_compare(raw[0], baseline.raw[0]) >= 0 && decimal_compare(raw[1], baseline.raw[1]) >= 0;
			const span = stamp - baseline.at;
			const shift = magnitude(span - (monotonic - baseline.up)) > 8;
			if (span == 0 && active[id] && continuous && !options.disrupted)
				continue;
			const delta = continuous ? [decimal_math(raw[0], baseline.raw[0], -1),
				decimal_math(raw[1], baseline.raw[1], -1)] : ['0', '0'];
			item.total = add(item.total, delta);
			if (span > 0) {
				const kind = !continuous || shift ? missing : options.disrupted || options.disrupted_ids?.[id] || span > 62 ||
					int(baseline.at / 60) != int((stamp - 1) / 60) ? spread : measured;
				const known = kind == missing ? ['0', '0'] : delta;
				write_row(store, transaction, id, [baseline.at, stamp, ...known, kind]);
				if (kind != missing) {
					const day = date_label(baseline.at, false);
					if (day == date_label(stamp - 1, false)) {
						if (item.today?.day != day)
							item.today = { day, bytes: ['0', '0'] };
						item.today.bytes = add(item.today.bytes, known);
					}
					item.latest = stamp;
					state.last_sample = max(state.last_sample ?? stamp, stamp);
				}
			}
			else if (span < 0 && shift) {
				write_row(store, transaction, id, [stamp, baseline.at, '0', '0', missing]);
			}
		}
		if (active[id] && valid) {
			const newly_created = options.zero?.[id];
			item.baseline = { at: stamp, up: monotonic, epoch, raw: newly_created ? ['0', '0'] : raw };
		}
		else {
			delete item.baseline;
		}
	}
	return write_json(store.journal, transaction) && replay(store);
};

function point(start, end) {
	return { start, end, first: null, last: null, covered: 0, value: null };
}

function accumulate(target, start, end, covered, value) {
	target.first = target.first == null ? start : min(target.first, start);
	target.last = target.last == null ? end : max(target.last, end);
	target.covered += covered;
	target.value = target.value ? add(target.value, value) : value;
}

function read_minutes(store, begin, end, visit, instance) {
	// Records live with their starting minute. Long intervals are only counted
	// in a query that includes both endpoints, so earlier shards can be skipped.
	for (let shard = segment(begin); shard < end; shard += 3600) {
		const file = read_json(filename(store.minutes, shard), {});
		for (let id in instance == null ? keys(file) : [instance])
			for (let row in file[id] ?? [])
				if (row[0] >= begin && row[0] < end)
					visit(id, row);
	}
}

export function maintain(store, settings, now, configured) {
	if (!replay(store))
		return false;
	const state = copy(store.state);
	let changed = false;
	const minute_cutoff = day_start(now, settings.minute_retention_days - 1);
	const hour_cutoff = day_start(now, settings.hour_retention_days - 1);
	for (let id in keys(state.series)) {
		const item = state.series[id];
		if (configured && !configured[id] && !item.baseline && (item.latest ?? 0) < min(minute_cutoff, hour_cutoff)) {
			delete state.series[id];
			changed = true;
		}
	}
	for (let key in keys(state.dirty)) {
		const start = +key;
		const end = hour_end(start);
		if (end > now)
			continue;
		const path = filename(store.hours, start);
		const archive = start < minute_cutoff ? read_json(path, { end, instances: {} }) : { end, instances: {} };
		read_minutes(store, start, end, (id, row) => {
			const item = archive.instances[id] ??= { point: point(start, end), intervals: [] };
			if (row[4] == missing)
				item.gap = true;
			else if (row[4] == measured && row[1] <= end) {
				if (start < minute_cutoff && item.point.last != null && row[0] < item.point.last)
					return;
				accumulate(item.point, row[0], row[1], row[1] - row[0], bytes(row));
			}
			else if (!length(filter(item.intervals, (existing) => sprintf('%J', existing) == sprintf('%J', row))))
				push(item.intervals, row);
		});
		if (!write_json(path, archive))
			return false;
		state.last_archive = max(state.last_archive ?? 0, end);
		delete state.dirty[key];
		changed = true;
	}
	if (changed && !write_json(store.snapshot, state))
		return false;
	if (changed)
		store.state = state;
	let ok = true;
	for (let stamp in buckets(store.minutes)) {
		if (stamp + 3600 > minute_cutoff)
			continue;
		ok = fs.unlink(filename(store.minutes, stamp)) && ok;
	}
	for (let stamp in buckets(store.hours)) {
		if (stamp >= hour_cutoff)
			continue;
		const path = filename(store.hours, stamp);
		const archive = read_json(path, {});
		let attachment = false;
		for (let id in keys(archive.instances ?? {}))
			for (let row in archive.instances[id].intervals)
				attachment ||= row[1] > hour_cutoff;
		if (!attachment)
			ok = fs.unlink(path) && ok;
	}
	return ok;
};

export function query(store, settings, id, begin, end, grain, now, compact) {
	if (!replay(store))
		return { error: 'storage_error' };
	const minute = grain == 'minute';
	const cutoff = day_start(now, (minute ? settings.minute_retention_days : settings.hour_retention_days) - 1);
	if (minute && end <= cutoff)
		return { error: 'minute_retention', cutoff };
	const from = max(begin, cutoff);
	const bins = {};
	const intervals = [];
	let covered = 0, first = null, last = null, total = null;
	let recorded_gap = false;
	const ingest = (start, finish, first_data, last_data, duration, value) => {
		const key = grain == 'day' ? day_start(start, 0) : start;
		const bin_end = grain == 'day' ? day_start(key, -1) : finish;
		const item = bins[key] ??= point(max(key, begin), min(bin_end, end));
		accumulate(item, first_data, last_data, duration, value);
	};
	const read_row = (row, step) => {
		if (row[4] == missing) {
			recorded_gap = true;
			return;
		}
		if (row[0] < from || row[1] > end)
			return;
		if (row[4] == spread) {
			push(intervals, row);
			return;
		}
		const start = step == 60 ? row[0] - row[0] % 60 : hour_start(row[0]);
		ingest(start, step == 60 ? start + 60 : hour_end(start), row[0], row[1], row[1] - row[0], bytes(row));
	};
	const current = hour_start(now);
	if (end > from && minute) {
		read_minutes(store, from, end, (row_id, row) => read_row(row, 60), id);
	}
	else if (end > from) {
		for (let stamp in buckets(store.hours)) {
			if (stamp < from - 3600 || stamp >= min(end, current))
				continue;
			const archive = read_json(filename(store.hours, stamp), {});
			const archived = archive.instances?.[id];
			const item = archived?.point;
			if (archived?.gap)
				recorded_gap = true;
			if (item?.value && item.first >= from && item.last <= end)
				ingest(stamp, item.end, item.first, item.last, item.covered, item.value);
			for (let row in archived?.intervals ?? [])
				if (row[0] >= from && row[1] <= end)
					push(intervals, row);
		}
		if (end > current)
			read_minutes(store, max(from, current), min(end, now), (row_id, row) => read_row(row, 3600), id);
	}
	const points = [];
	for (let key in sort(keys(bins), (a, b) => +a - +b)) {
		const item = bins[key];
		covered += item.covered;
		first = first == null ? item.first : min(first, item.first);
		last = last == null ? item.last : max(last, item.last);
		total = total ? add(total, item.value) : item.value;
		const input = item.value[0], output = item.value[1], timezone_offset = offset(item.start);
		const coverage = item.covered == 0 ? 'missing' : item.covered >= item.end - item.start ? 'complete' : 'partial';
		const provisional = !minute && item.end > current;
		push(points, compact ? [item.start, item.end, input, output, timezone_offset, coverage == 'complete', provisional] :
			{ start: item.start, end: item.end, input, output, offset: timezone_offset, coverage, provisional,
				label: date_label(item.start, grain != 'day') });
	}
	for (let row in intervals)
		total = total ? add(total, bytes(row)) : bytes(row);
	const timestamps = [first, last, store.state.started, store.state.series[id]?.latest, store.state.last_archive];
	const labels = {};
	for (let stamp in timestamps)
		if (stamp != null)
			labels[stamp] = { date: date_label(stamp, true), offset: offset(stamp) };
	const ticks = [];
	for (let i = 0; i <= 4; i++) {
		let stamp = int(begin + (end - begin) * i / 4);
		if (grain == 'hour')
			stamp = max(begin, hour_start(stamp));
		else if (grain == 'day')
			stamp = max(begin, day_start(stamp, 0));
		if (i == 0 || ticks[length(ticks) - 1].stamp != stamp)
			push(ticks, { stamp, date: date_label(stamp, grain != 'day') });
	}
	return {
		grain, start: begin, end, scope_revision: store.revision, points, total, compact: !!compact,
		lifetime: store.state.series[id]?.total, started: store.state.started,
		first, last, covered, gap: recorded_gap || covered < min(end, now - now % 60) - begin, cutoff,
		undistributed: length(intervals), last_sample: store.state.series[id]?.latest,
		last_archive: store.state.last_archive, provisional: !minute && end > current && begin < now,
		labels, ticks, now
	};
};
