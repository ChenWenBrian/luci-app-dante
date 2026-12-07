'use strict';
'require fs';
'require rpc';
'require ui';

const request = (method, params) => rpc.declare({ object: 'dante-traffic', method, params, reject: true });
const getScope = request('get_scope');
const readScope = () => getScope().catch(async () => {
	const result = await fs.exec('/bin/sh', ['/usr/libexec/dante-info.sh', 'traffic_runtime']).catch(() => null);
	const status = result?.stdout?.trim();
	return { error: ['no_uloop', 'traffic_worker_stopped', 'traffic_rpc_failed'].includes(status) ? status : 'traffic_rpc_failed' };
});
const getSummary = request('get_summary');
const getHistory = request('get_history', ['id', 'grain', 'preset', 'start_local', 'end_local', 'compact']);
const applySettings = request('apply_settings', ['zones', 'devices', 'minute_retention_days',
	'hour_retention_days', 'settings_revision', 'request_id']);

function message(code) {
	return ({
		active: _('Collecting traffic statistics'),
		waiting: _('Waiting for a Dante instance to start collecting'),
		starting: _('Starting traffic statistics'),
		scope_unavailable: _('Statistics scope is unavailable'),
		scope_partial: _('Statistics scope is partially unavailable'),
		inactive_device: _('Device or interface is offline'),
		inactive_zone: _('Firewall zone is missing from the active rules'),
		unsupported_zone: _('Firewall zone contains an unsupported match'),
		invalid_id: _('The instance has no valid traffic statistics ID'),
		duplicate_id: _('The traffic statistics ID is shared by multiple instances'),
		unverified_cgroup: _('The Dante instance could not be verified in its cgroup'),
		no_cgroup2: _('Traffic statistics unavailable. cgroup v2 is not mounted.'),
		no_cgroup: _('Traffic statistics unavailable. No service cgroup was found.'),
		no_nft_json: _('Traffic statistics unavailable. nftables JSON support is required.'),
		no_socket: _('Traffic statistics unavailable. Install kmod-nft-socket and check socket cgroupv2 support.'),
		no_uloop: _('Unable to load ucode-mod-uloop. Install ucode-mod-uloop and kmod-nft-socket from the firmware feed, then restart Dante.'),
		traffic_worker_stopped: _('The traffic statistics service has not started. Check the dante-traffic entries in the system log.'),
		traffic_rpc_failed: _('Unable to access the traffic statistics interface. Reload the page or check the LuCI RPC permissions.'),
		rules_failed: _('Unable to install the traffic counting rules'),
		storage_error: _('Unable to read or write the traffic statistics history'),
		commit_failed: _('Unable to save the traffic statistics settings'),
		invalid_settings: _('Invalid traffic statistics settings'),
		invalid_retention: _('Enter positive whole numbers for both retention periods.'),
		unknown_selection: _('A selected zone, device or interface is unknown'),
		revision_conflict: _('The traffic settings changed in another session. Review the current settings and try again.'),
		invalid_query: _('Enter a valid start and end time.'),
		minute_range: _('Minute trends support periods up to 72 hours.'),
		minute_retention: _('This time is outside minute retention. Use Traffic totals for older data.'),
		unknown_instance: _('No traffic history is available for this instance'),
	})[code] || _('Traffic statistics unavailable');
}

const pairOrder = _('Received (Input) / Sent (Output)');
const unavailable = '—';

function byteSize(raw) {
	if (raw == null)
		return unavailable;
	const value = BigInt(raw);
	const [unit, divisor] = value >= 1073741824n ? ['GiB', 1073741824n] :
		value >= 1048576n ? ['MiB', 1048576n] : ['KiB', 1024n];
	const tenths = (value * 10n + divisor / 2n) / divisor;
	return value > 0n && tenths == 0n ? '<0.1 ' + unit :
		(Number(tenths) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + unit;
}

function pair(input, output) {
	return byteSize(input) + ' / ' + byteSize(output);
}

function rawPair(input, output) {
	return input == null && output == null ? pairOrder :
		_('%s bytes received / %s bytes sent').format(input ?? unavailable, output ?? unavailable);
}

const chartUnits = ['KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
const chartColors = ['#287eb6', '#b75b22'];
const chartKeys = ['input', 'output'];
const chartLabels = [_('Received (Input)'), _('Sent (Output)')];

function chartSize(raw) {
	if (raw == null)
		return unavailable;
	const value = Number(raw);
	const power = Math.min(chartUnits.length, Math.max(1, Math.floor(Math.log10(value || 1) / 3)));
	const quantity = value / 1000 ** power;
	return (quantity > 0 && quantity < 0.01 ? '<0.01' : quantity.toLocaleString(undefined, { maximumFractionDigits: 2 })) +
		' ' + chartUnits[power - 1];
}

function verticalScale(peak) {
	const target = Math.max(1000, peak * 1.1);
	const idealStep = target / 5;
	const magnitude = 10 ** Math.floor(Math.log10(idealStep));
	const step = [1, 2, 2.5, 5, 10].find(factor => factor * magnitude >= idealStep) * magnitude;
	const steps = Math.ceil(target / step);
	const maximum = steps * step;
	const power = Math.min(chartUnits.length, Math.max(1, Math.floor(Math.log10(maximum) / 3)));
	return { step, steps, maximum, divisor: 1000 ** power, unit: chartUnits[power - 1] };
}

const detailsStyle = `
	.modal:has(.dante-traffic-details) { width: min(1180px, calc(100vw - 24px)); max-width: calc(100vw - 24px); min-width: 0; }
	.dante-traffic-details { max-width: 100%; }
	.dante-traffic-details .traffic-panels { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
	.dante-traffic-details .traffic-panel { min-width: 0; margin: 0; padding: .85rem; border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: .4rem; }
	.dante-traffic-details h3 { margin: 0 0 .65rem; padding: 0; }
	.dante-traffic-details .traffic-controls { display: flex; flex-wrap: wrap; gap: .45rem .55rem; align-items: end; margin-bottom: .7rem; }
	.dante-traffic-details .traffic-time { display: grid; gap: .2rem; min-width: 0; }
	.dante-traffic-details .traffic-query { display: inline-flex; align-self: end; justify-self: start; }
	.dante-traffic-details .traffic-query button { margin: 0; border-start-end-radius: 0; border-end-end-radius: 0; }
	.dante-traffic-details .traffic-query select {
		box-sizing: border-box; flex: 0 0 28px; width: 28px; min-width: 0; max-width: 28px;
		margin: 0; padding-inline: 0; appearance: none; background-image: none; text-align: center;
		border-start-start-radius: 0; border-end-start-radius: 0;
		border-inline-start-color: color-mix(in srgb, currentColor 35%, transparent);
	}
	.dante-traffic-details .traffic-query option { background: Canvas; color: CanvasText; }
	.dante-traffic-details .traffic-meta { display: grid; gap: .2rem; font-size: .875rem; line-height: 1.35; margin-bottom: .45rem; }
	.dante-traffic-details .traffic-note { margin: .35rem 0; padding: .25rem .55rem; border-inline-start: 2px solid #b75b22; font-size: .875rem; line-height: 1.35; }
	.dante-traffic-details .traffic-table { max-height: 19rem; overflow: auto; }
	.dante-traffic-details .traffic-chart { position: relative; min-width: 0; }
	.dante-traffic-details .traffic-chart canvas { display: block; width: 100%; height: 238px; }
	.dante-traffic-details .traffic-chart-overlay { position: absolute; inset: 0; pointer-events: none; }
	.dante-traffic-details .traffic-tooltip { position: absolute; z-index: 1; pointer-events: none; padding: .5rem .65rem; max-width: calc(100% - 8px); background: Canvas; color: CanvasText; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: .35rem; box-shadow: 0 2px 8px #0003; font-size: .8rem; line-height: 1.4; }
	.dante-traffic-details .traffic-tooltip-line { display: flex; justify-content: space-between; gap: .85rem; }
	@media (min-width: 1050px) {
		.dante-traffic-details .traffic-controls { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)) auto; }
		.dante-traffic-details .traffic-controls input { width: 100%; min-width: 0; }
	}
	@media (max-width: 900px) {
		.dante-traffic-details .traffic-panels { grid-template-columns: minmax(0, 1fr); }
	}
`;

function localInput(label, minute, changed) {
	const date = E('input', { type: 'datetime-local', step: minute ? 60 : 3600, class: 'cbi-input-text', 'aria-label': label });
	date.addEventListener('input', changed);
	const wholeHour = () => {
		if (!minute && date.value)
			date.value = date.value.slice(0, 13) + ':00';
	};
	date.addEventListener('change', wholeHour);
	return {
		node: E('label', { class: 'traffic-time' }, [label, date]),
		get: () => { wholeHour(); return date.value; },
		set: value => { date.value = value; wholeHour(); }
	};
}

function reportPoints(result) {
	if (!result.compact)
		return result.points;
	return result.points.map(([start, end, input, output, offset, complete, provisional]) => {
		const local = new Date((start + offset) * 1000).toISOString();
		const label = local.slice(0, result.grain === 'day' ? 10 : 16).replace('T', ' ');
		return { start, end, input, output, label, coverage: complete ? 'complete' : 'partial', provisional };
	});
}

function scopeOption(value) {
	return value[0] === '@' ? _('Interface: %s').format(value.slice(1)) : _('Device: %s').format(value);
}

function selectedSet(items) {
	return Array.from(new Set(items || [])).sort();
}

function choices(values, options, allowChanges) {
	const widget = new ui.Dropdown(values, Object.fromEntries(options), {
		multiple: true, optional: true, sort: options.map(([key]) => key), disabled: !allowChanges
	});
	return { node: widget.render(), value: () => selectedSet(widget.getValue()) };
}

function scopeInfo(node, current) {
	const effective = current.effective.map(item => item.kind === 'zone' ? item.name :
		scopeOption(item.name) + (item.name[0] === '@' ? ' → ' + item.device : ''));
	const active = !current.zones.length && !current.devices.length ? _('All traffic belonging to Dante instances') :
		(effective.join(', ') || unavailable);
	node.replaceChildren(E('p', {}, [_('Effective scope'), ' · ', active]),
		E('p', {}, message(current.state)),
		...(current.unavailable || []).map(item => E('p', {}, `${item.name} · ${message(item.reason)}`)),
		current.cleanup_error ? E('p', { class: 'alert-message warning' }, _('Old traffic records could not be removed. Cleanup will be retried.')) : '');
}

function field(name, control) {
	control.setAttribute('aria-label', name);
	return E('div', { class: 'cbi-value' }, [E('div', { class: 'cbi-value-title' }, name),
		E('div', { class: 'cbi-value-field' }, control)]);
}

function plot(canvas, overlay, tooltip, result) {
	const width = Math.round(canvas.getBoundingClientRect().width);
	const height = 238;
	const ratio = window.devicePixelRatio || 1;
	for (const layer of [canvas, overlay]) {
		layer.width = width * ratio;
		layer.height = height * ratio;
	}
	tooltip.hidden = true;
	const ctx = canvas.getContext('2d');
	const hover = overlay.getContext('2d');
	if (!ctx || !hover || width <= 81)
		return;
	ctx.scale(ratio, ratio);
	hover.scale(ratio, ratio);
	const points = result.points;
	const minute = result.grain === 'minute';
	const top = 12, bottom = height - 34, left = 71, right = width - 10;
	const axis = verticalScale(points.reduce((max, p) => Math.max(max, Number(p.input ?? 0), Number(p.output ?? 0)), 0));
	const scale = (stamp) => left + (right - left) * (stamp - result.start) / (result.end - result.start);
	const y = (raw) => bottom - (bottom - top) * Number(raw) / axis.maximum;
	const center = point => (scale(point.start) + scale(point.end)) / 2;
	const barRect = (point, index) => {
		const slot = scale(point.end) - scale(point.start);
		const bar = Math.min(slot * 0.35, 24);
		const gap = Math.min(slot * 0.1, 1);
		const barHeight = Math.max(1, bottom - y(point[chartKeys[index]]));
		return { x: center(point) + (index ? gap : -bar - gap), y: bottom - barHeight, width: bar, height: barHeight };
	};
	const ink = getComputedStyle(canvas).color;
	ctx.font = '11px sans-serif';
	for (let i = 0; i <= axis.steps; i++) {
		const value = i * axis.step;
		const line = y(value);
		ctx.fillStyle = ink;
		ctx.fillText((value / axis.divisor).toLocaleString(undefined, { maximumFractionDigits: 3 }) + ' ' + axis.unit, 0, line + 4);
		ctx.globalAlpha = 0.2;
		ctx.fillRect(left, line, right - left, 1);
		ctx.globalAlpha = 1;
	}
	for (const [i, tick] of result.ticks.entries()) {
		if (width < 450 && i % 2 && i < result.ticks.length - 1)
			continue;
		const stamp = tick.stamp;
		const label = tick.date.slice(result.grain === 'minute' && result.end - result.start <= 21600 ? 11 : 5);
		ctx.fillText(label, Math.max(left, Math.min(scale(stamp) - ctx.measureText(label).width / 2,
			right - ctx.measureText(label).width)), bottom + 18);
	}
	for (const [index, key] of chartKeys.entries()) {
		ctx.strokeStyle = ctx.fillStyle = chartColors[index];
		ctx.lineWidth = 2;
		let prior = null;
		for (const point of points) {
			const middle = center(point);
			if (minute) {
				ctx.beginPath();
				if (prior?.end === point.start && prior.coverage === 'complete' && point.coverage === 'complete') {
					ctx.moveTo(center(prior), y(prior[key]));
					ctx.lineTo(middle, y(point[key]));
					ctx.stroke();
				}
				const dot = points.length > 180 ? 1 : 2.5;
				ctx.fillRect(middle - dot / 2, y(point[key]) - dot / 2, dot, dot);
			}
			else {
				const bar = barRect(point, index);
				ctx.globalAlpha = point.provisional ? 0.55 : 1;
				ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
				ctx.globalAlpha = 1;
			}
			prior = point;
		}
	}
	let lastPoint, lastIndex;
	const clearHover = () => {
		hover.clearRect(0, 0, width, height);
		tooltip.hidden = true;
	};
	canvas.onpointerleave = clearHover;
	canvas.onpointermove = event => {
		const rect = canvas.getBoundingClientRect();
		const x = event.clientX - rect.left;
		const pointerY = event.clientY - rect.top;
		if (x < left || x > right || pointerY < top || pointerY > bottom)
			return clearHover();
		const stamp = result.start + (x - left) * (result.end - result.start) / (right - left);
		const point = points.find(p => p.start <= stamp && stamp < p.end);
		if (!point)
			return clearHover();
		const index = minute ? -1 : chartKeys.findIndex((key, i) => {
			const bar = barRect(point, i);
			return x >= bar.x && x <= bar.x + bar.width && pointerY >= bar.y && pointerY <= bar.y + bar.height;
		});
		if (!minute && index < 0)
			return clearHover();
		if (tooltip.hidden || lastPoint !== point || lastIndex !== index) {
			hover.clearRect(0, 0, width, height);
			if (minute) {
				const middle = center(point);
				hover.strokeStyle = ink;
				hover.lineWidth = 1;
				hover.globalAlpha = 0.45;
				hover.beginPath();
				hover.moveTo(middle, top);
				hover.lineTo(middle, bottom);
				hover.stroke();
				hover.globalAlpha = 1;
				for (const [i, key] of chartKeys.entries()) {
					hover.beginPath();
					hover.arc(middle, y(point[key]), i ? 3.5 : 6, 0, 2 * Math.PI);
					hover.fillStyle = chartColors[i];
					hover.fill();
					hover.strokeStyle = '#fff';
					hover.stroke();
				}
			}
			else {
				const bar = barRect(point, index);
				hover.fillStyle = chartColors[index];
				hover.fillRect(bar.x, bar.y, bar.width, bar.height);
				hover.strokeStyle = ink;
				hover.strokeRect(bar.x, bar.y, bar.width, bar.height);
			}
			tooltip.replaceChildren(E('strong', {}, point.label), ...chartKeys.map((key, i) =>
				E('div', { class: 'traffic-tooltip-line' }, [
					E('span', {}, [E('span', { style: 'color:' + chartColors[i], 'aria-hidden': 'true' }, '■ '), chartLabels[i]]),
					E(index === i ? 'strong' : 'span', {}, chartSize(point[key]))
				])));
			tooltip.hidden = false;
			lastPoint = point;
			lastIndex = index;
		}
		const anchor = minute ? center(point) : x;
		const tipLeft = anchor + 12 + tooltip.offsetWidth < width ? anchor + 12 : anchor - tooltip.offsetWidth - 12;
		tooltip.style.left = Math.max(4, tipLeft) + 'px';
		tooltip.style.top = Math.max(4, Math.min(pointerY + 12, height - tooltip.offsetHeight - 4)) + 'px';
	};
}

function showReport(node, result, watchers) {
	watchers.get(node)?.disconnect();
	watchers.delete(node);
	if (result.error) {
		node.replaceChildren(E('p', { role: 'alert' }, message(result.error)));
		return;
	}
	result.points = reportPoints(result);
	const date = stamp => result.labels?.[stamp]?.date ?? unavailable;
	const totals = result.total || [];
	const lifetime = result.lifetime || [];
	const status = [];
	if (result.gap)
		status.push(_('The selected period contains gaps.'));
	if (result.undistributed)
		status.push(_('Totals include bytes whose distribution within the selected period is unknown.'));
	if (result.provisional)
		status.push(_('The current hour is incomplete.'));
	if (result.state && result.state !== 'active')
		status.push(message(result.state));
	const canvas = E('canvas', { role: 'img',
		'aria-label': result.grain === 'minute' ? _('Minute trend chart') : _('Traffic totals chart') });
	const overlay = E('canvas', { class: 'traffic-chart-overlay', 'aria-hidden': 'true' });
	const tooltip = E('div', { class: 'traffic-tooltip', role: 'tooltip', hidden: '' });
	const chart = E('div', { class: 'traffic-chart' }, [canvas, overlay, tooltip]);
	const table = E('details', {}, [E('summary', {}, _('Saved data points'))]);
	const note = status.length ? E('div', { class: 'traffic-note' }, status.join(' ')) : '';
	const contents = [
		E('div', { class: 'traffic-meta' }, [
			E('div', {}, [E('strong', {}, _('Collection started')), ' ', date(result.started)]),
			E('div', {}, [E('strong', {}, _('Since collection started')), ' ', pair(...lifetime)]),
			E('div', {}, [E('strong', {}, _('Period total')), ' ', pair(...totals)])
		]),
		result.points.length ? E('div', {}, [
			E('div', { style: 'display:flex;gap:1em;flex-wrap:wrap' }, chartLabels.map((label, i) =>
				E('span', {}, [E('span', { style: 'color:' + chartColors[i] }, '■ '), label]))), chart, note, table
		]) : E('div', {}, [E('div', {}, _('No saved data')), note])
	];
	node.replaceChildren(...contents);
	if (result.points.length) {
		table.addEventListener('toggle', () => {
			if (!table.open || table.children.length > 1)
				return;
			table.append(E('div', { class: 'traffic-table' }, E('table', { class: 'table' }, [
				E('tr', { class: 'tr table-titles' }, [_('Time'), _('Received (Input)'), _('Sent (Output)')]
					.map(label => E('th', { class: 'th' }, label))),
				...result.points.map(p => E('tr', { class: 'tr' }, [
					E('td', { class: 'td' }, p.label +
						(p.provisional || p.coverage !== 'complete' ? ' · ' + _('Incomplete') : '')),
					E('td', { class: 'td' }, byteSize(p.input)),
					E('td', { class: 'td' }, byteSize(p.output))
				]))
			])));
		});
		const watcher = new ResizeObserver(() => plot(canvas, overlay, tooltip, result));
		watcher.observe(canvas);
		watchers.set(node, watcher);
	}
}

return L.Class.extend({
	pairOrder,
	load: () => Promise.all([readScope(), getSummary().catch(() => null)]),
	create: function(initial, root) {
		let [scope, summary] = initial;
		let scopeSequence = 0, summarySequence = 0, details, settingsPanel, applying = false;
		const watchers = new Map();
		const closeDetails = () => {
			for (const watcher of watchers.values())
				watcher.disconnect();
			watchers.clear();
			details = null;
		};
		const fillCell = (link, section) => {
			const item = summary?.instances?.[section];
			const text = pair(item?.input, item?.output);
			link.textContent = text;
			link.title = item?.state && !['waiting', 'running'].includes(item.state) ? message(item.state) :
				rawPair(item?.input, item?.output);
			link.setAttribute('aria-label', _('Today’s traffic · %s · %s').format(pairOrder, text));
		};
		const refresh = async () => {
			const seq = ++summarySequence;
			const [current, updated] = await Promise.all([getSummary().catch(() => null), readScope()]);
			if (seq !== summarySequence || applying)
				return;
			if (updated?.choices && (!current || updated.scope_revision === current.scope_revision))
				scope = updated;
			else if (updated?.error)
				scope = updated;
			if (current && (!scope || scope.scope_revision === current.scope_revision))
				summary = current;
			for (const link of root()?.querySelectorAll('[data-dante-traffic]') || [])
				fillCell(link, link.dataset.danteTraffic);
			if (settingsPanel?.node.isConnected && scope) {
				const info = settingsPanel.node.querySelector('[data-traffic-scope]');
				if (info && scope.choices)
					scopeInfo(info, scope);
				else
					settingsPanel.render();
			}
			if (details && !details.node.isConnected)
				closeDetails();
			if (details)
				return details.refresh(summary || scope);
		};
		const open = async (section, title) => {
			closeDetails();
			const item = summary?.instances?.[section];
			const closeButton = E('button', { type: 'button', class: 'btn', click: () => {
				closeDetails();
				ui.hideModal();
			} }, _('Close'));
			const node = E('div', { class: 'dante-traffic-details' });
			ui.showModal(_('Traffic statistics · %s').format(title), [E('style', {}, detailsStyle), node,
				E('div', { class: 'right' }, closeButton)]);
			if (!item?.id || item.state === 'duplicate_id') {
				node.append(E('p', {}, message(item?.state || summary?.state || scope?.error || 'unknown_instance')));
				return;
			}
			const grid = E('div', { class: 'traffic-panels' });
			node.append(grid);
			const panels = ['minute', 'summary'].map(grain => {
				const minute = grain === 'minute';
				let preset = minute ? 60 : 1440, lastClock, seq = 0;
				const markCustom = () => { preset = 0; seq++; };
				const from = localInput(_('Start time'), minute, markCustom);
				const to = localInput(_('End time'), minute, markCustom);
				const report = E('div', { 'aria-live': 'polite' });
				const read = async (current) => {
					if (!current || !node.isConnected)
						return;
					lastClock = current;
					const sequence = ++seq;
					const revision = current.scope_revision;
					const start = preset ? undefined : from.get();
					const end = preset ? undefined : to.get();
					if (!preset && (!start || !end || start > end)) {
						showReport(report, { error: 'invalid_query' }, watchers);
						return;
					}
					const result = await getHistory(item.id, grain, preset, start, end, true)
						.catch(() => ({ error: 'unavailable' }));
					if (sequence !== seq || !node.isConnected || revision !== (summary || scope)?.scope_revision ||
						(result.scope_revision && result.scope_revision !== revision))
						return;
					if (preset && result.start_local && result.end_local) {
						from.set(result.start_local);
						to.set(result.end_local);
					}
					showReport(report, result, watchers);
				};
				const presets = minute ? [
					[15, _('Last 15 minutes')], [60, _('Last 1 hour')], [360, _('Last 6 hours')],
					[1440, _('Last 24 hours')], [4320, _('Last 72 hours')]
				] : [[1440, _('Last 24 hours')], [10080, _('Last 7 days')], [43200, _('Last 30 days')]];
				const ranges = E('select', { class: 'btn cbi-button-action', 'aria-label': _('Quick time ranges') }, [
					E('option', { value: '', disabled: true, selected: true }, '▾'),
					...presets.map(([value, label]) => E('option', { value }, label))
				]);
				ranges.addEventListener('change', () => {
					preset = Number(ranges.value);
					ranges.value = '';
					return read(lastClock);
				});
				grid.append(E('section', { class: 'traffic-panel' }, [
					E('h3', {}, minute ? _('Minute trend') : _('Traffic totals')),
					E('div', { class: 'traffic-controls' }, [from.node, to.node,
						E('div', { class: 'traffic-query' }, [E('button', { type: 'button', class: 'btn cbi-button-action',
							click: () => read(lastClock) }, _('Query')), ranges])
					]), report
				]));
				return { read, live: () => preset !== 0 };
			});
			details = { node, refresh: latest => {
				if (!latest)
					return;
				return Promise.all(panels.filter(p => p.live()).map(p => p.read(latest)));
			} };
			return refresh();
		};
		const renderSettings = (readonly) => {
			const node = E('div');
			const render = () => {
				if (!scope || scope.error) {
					node.replaceChildren(E('p', { 'data-traffic-status': '' }, message(scope?.error)));
					return;
				}
				const loaded = scope;
				const zones = choices(loaded.zones, selectedSet([...loaded.choices.zones, ...loaded.zones]).map(name => [name, name]), !readonly);
				const deviceKeys = [...loaded.choices.devices, ...loaded.choices.interfaces.map(name => '@' + name), ...loaded.devices];
				const devices = choices(loaded.devices, selectedSet(deviceKeys).map(value => [value, scopeOption(value)]), !readonly);
				const retention = initial => E('input', { type: 'number', min: 1, max: 2147483647, step: 1,
					class: 'cbi-input-text', value: initial, disabled: readonly });
				const minutes = retention(loaded.minute_retention_days);
				const hours = retention(loaded.hour_retention_days);
				const result = E('div', { role: 'status' });
				const apply = E('button', { type: 'button', class: 'btn cbi-button-apply', disabled: readonly, click: () => {
					if (applying || readonly)
						return;
					const nextZones = zones.value(), nextDevices = devices.value();
					const minute = minutes.valueAsNumber, hour = hours.valueAsNumber;
					if (!minutes.checkValidity() || !hours.checkValidity() || !Number.isInteger(minute) || !Number.isInteger(hour)) {
						result.textContent = message('invalid_retention');
						return;
					}
					const changed = JSON.stringify(nextZones) !== JSON.stringify(loaded.zones) ||
						JSON.stringify(nextDevices) !== JSON.stringify(loaded.devices);
					const shorter = minute < loaded.minute_retention_days || hour < loaded.hour_retention_days;
					const submit = async () => {
						applying = true;
						apply.disabled = true;
						const sequence = ++scopeSequence;
						const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
						try {
							const applied = await applySettings(nextZones, nextDevices, minute, hour, loaded.settings_revision, id);
							if (applied.error) {
								const error = message(applied.error) + (applied.selection ? ' · ' + applied.selection : '');
								if (applied.error === 'revision_conflict') {
									scope = await getScope().catch(() => scope);
									render();
									ui.addNotification(null, E('p', {}, error), 'warning');
								}
								else
									result.textContent = error;
								return;
							}
							if (sequence === scopeSequence) {
								scope = applied;
								summary = null;
								render();
								ui.addNotification(null, E('p', {}, _('Traffic statistics settings applied.')));
							}
						}
						catch (error) {
							result.textContent = message('unavailable');
						}
						finally {
							applying = false;
							apply.disabled = readonly;
							await refresh();
						}
					};
					if (!changed && !shorter)
						return submit();
					ui.showModal(_('Apply traffic statistics settings'), [
						changed ? E('p', {}, _('Changing scope clears today’s totals and all traffic history for every instance. Collection starts at zero after the new scope is applied. This cannot be undone.')) : '',
						shorter ? E('p', {}, _('Expired records will be deleted after the new retention period is applied.')) : '',
						E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: ui.hideModal }, _('Cancel')), ' ',
							E('button', { type: 'button', class: 'btn cbi-button-apply', click: () => { ui.hideModal(); return submit(); } }, _('Apply'))])
					]);
				} }, _('Apply traffic statistics settings'));
				const info = E('div', { 'data-traffic-scope': '' });
				scopeInfo(info, loaded);
				node.replaceChildren(E('h3', {}, _('Traffic statistics scope')),
					E('p', {}, _('Traffic is counted once when it matches any selected zone, device or interface. Leave both fields empty to count all instance traffic.')),
					field(_('Firewall zones'), zones.node), field(_('Network devices / interfaces'), devices.node),
					field(_('Minute retention (days)'), minutes), field(_('Hourly retention (days)'), hours),
					info,
					E('p', {}, _('Traffic history is cleared when the router reboots.')), result, apply);
			};
			settingsPanel = { node, render };
			render();
			return node;
		};
		return { refresh, renderSettings, cell: (id, title) => {
			const link = E('a', { href: '#', 'data-dante-traffic': id, click: event => {
				event.preventDefault();
				return open(id, title);
			} });
			fillCell(link, id);
			return link;
		} };
	}
});
