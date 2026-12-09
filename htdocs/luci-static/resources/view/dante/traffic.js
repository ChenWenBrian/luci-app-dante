'use strict';
'require fs';
'require rpc';
'require ui';
'require dom';
'require form';
'require uci';
'require firewall';
'require network';
'require tools.widgets as widgets';

const request = (method, params) => rpc.declare({ object: 'dante-traffic', method, params, reject: true });
const getScope = request('get_scope');
const readScope = () => getScope().then(scope => scope?.choices || scope?.error ? scope : { error: 'traffic_rpc_failed' })
	.catch(() => ({ error: 'traffic_rpc_failed' }));
const getSummary = request('get_summary');
const checkMode = request('check_mode', ['mode']);
const getHistory = request('get_history', ['id', 'grain', 'preset', 'start_local', 'end_local', 'compact']);
const validateSettings = request('validate_settings', ['enabled', 'mode', 'zones', 'devices',
	'minute_retention_days', 'hour_retention_days']);
const clearHistory = request('clear_history');
const trafficAction = async action => {
	const response = await fs.exec('/etc/init.d/dante', ['set_traffic', action]);
	return response.code === 0 ? {} : { error: 'traffic_action_failed' };
};

function message(code) {
	return ({
		active: _('Collecting traffic statistics'),
		disabled: _('Traffic statistics are stopped'),
		traffic_action_failed: _('Unable to change traffic collection. Check the system log.'),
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
		unverified_listener: _('The Dante TCP listener could not be verified'),
		ambiguous_listener: _('Another TCP listener overlaps this Dante instance'),
		no_tcp_counter: _('TCP port statistics unavailable. The firmware must support nftables TCP matches and named counters.'),
		no_cgroup2: _('Traffic statistics unavailable. cgroup v2 is not mounted.'),
		no_cgroup: _('Traffic statistics unavailable. No service cgroup was found.'),
		no_nft_json: _('Traffic statistics unavailable. nftables JSON support is required.'),
		no_socket: _('Traffic statistics unavailable. Install kmod-nft-socket and check socket cgroupv2 support.'),
		no_uloop: _('Unable to load ucode-mod-uloop. Install it from the firmware feed, then restart Dante.'),
		probe_failed: _('Unable to check the requirements for this collection mode.'),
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
const modeNames = {
	cgroup: _('Process-level'),
	tcp: _('TCP listening port')
};
const tcpModeNote = _('Client-side TCP only. Upstream connections and UDP are excluded.');
const tcpScopeNote = _('Counts all verified Dante listening ports.');
const tcpApproximateNote = _('Connection tracking matches are unavailable. Other TCP traffic using the same local address and port may be counted.');
const dependencyErrorStyle = 'color:#bc2727;font-weight:bold';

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

function scopePicker(option, values, candidates, readonly, fallbackLabel) {
	option.multiple = option.optional = option.nocreate = true;
	option.readonly = readonly;
	option.filter = (section, value) => candidates.includes(value);
	const node = option.renderWidget('scope', 0, values);
	const widget = dom.findClassInstance(node);
	const offered = new Set(Array.from(node.querySelectorAll('li[data-value]'), el => el.dataset.value));
	const missing = candidates.filter(value => !offered.has(value));
	if (missing.length) {
		widget.addChoices(missing, Object.fromEntries(missing.map(value => [value, fallbackLabel(value)])));
		widget.setValue(values);
	}
	return { node, value: () => selectedSet(L.toArray(widget.getValue())) };
}

function scopeInfo(node, current) {
	if (current.error) {
		node.replaceChildren(E('strong', {}, message('unavailable')));
		return;
	}
	const effective = [
		...current.effective.filter(item => item.kind === 'zone').map(item => _('%s zone').format(item.name)),
		...current.effective.filter(item => item.kind !== 'zone')
			.map(item => _('%s interface').format(item.name[0] === '@' ? item.name.slice(1) : item.name))
	];
	const active = current.collecting && !current.capability && ['active', 'scope_partial'].includes(current.state);
	const list = effective.length === 2 ? _('%s and %s').format(...effective) : effective.join(' · ');
	const missingCapability = current.capability && current.state === current.capability && current.state !== 'starting';
	const headline = !active ? message(missingCapability ? 'unavailable' : current.state) :
		current.mode === 'tcp' ? _('Collecting TCP traffic') :
		!effective.length ? _('Collecting all traffic') :
		effective.length <= 3 ? _('Collecting all traffic for %s').format(list) : _('Collecting traffic for selected scopes');
	const status = active && current.worker_pid ? _('%s (PID %s)').format(headline, current.worker_pid) : headline;
	node.replaceChildren(E('strong', { style: active ? 'color:#16803d;overflow-wrap:anywhere' : null }, status),
		active && Number.isInteger(current.collection_uptime) ?
			E('div', { style: 'margin-top:.2rem' }, _('Running for %t').format(current.collection_uptime)) : '',
		active && effective.length > 3 ? E('div', { class: 'cbi-value-description', style: 'overflow-wrap:anywhere' }, list) : '',
		current.diagnostic && current.state !== current.capability ? E('details', { style: 'margin-top:.35rem' }, [
			E('summary', {}, _('Diagnostic details')),
			E('code', { style: 'white-space:normal;overflow-wrap:anywhere' }, current.diagnostic)
		]) : '',
		...(current.unavailable || []).map(item => E('div', { class: 'cbi-value-description' }, `${item.name} · ${message(item.reason)}`)),
		current.cleanup_error ? E('p', { class: 'alert-message warning' }, _('Old traffic records could not be removed. Cleanup will be retried.')) : '');
}

function field(name, control, description) {
	control.setAttribute('aria-label', name);
	return E('div', { class: 'cbi-value' }, [E('div', { class: 'cbi-value-title' }, name),
		E('div', { class: 'cbi-value-field' }, [control, description ?? ''])]);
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
	load: () => Promise.all([readScope(), getSummary().catch(() => null), firewall.getZones().catch(() => []),
		network.getNetworks().catch(() => []), network.getDevices().catch(() => [])]),
	create: function(initial, root) {
		const [, , firewallZones, networks, networkDevices] = initial;
		let [scope, summary] = initial;
		let summarySequence = 0, details, settingsPanel, applying = false;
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
		const refresh = async (statusOnly = false) => {
			const seq = ++summarySequence;
			const updated = await readScope();
			const updateTotals = !statusOnly || scope?.scope_revision !== updated?.scope_revision || scope?.mode !== updated?.mode;
			const current = updateTotals ? await getSummary().catch(() => null) : summary;
			if (seq !== summarySequence || applying)
				return;
			if (updated?.choices && (!current || (updated.scope_revision === current.scope_revision && updated.mode === current.mode)))
				scope = updated;
			else if (updated?.error)
				scope = updated;
			if (current && (!scope || (scope.scope_revision === current.scope_revision && scope.mode === current.mode)))
				summary = current;
			for (const link of root()?.querySelectorAll('[data-dante-traffic]') || [])
				fillCell(link, link.dataset.danteTraffic);
			if (settingsPanel?.node.isConnected && scope) {
				if (settingsPanel.update)
					settingsPanel.update(scope);
				else
					settingsPanel.render();
			}
			if (details && !details.node.isConnected)
				closeDetails();
			if (details && updateTotals)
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
			const modeNote = E('div', { class: 'traffic-note', hidden: '' }, tcpModeNote);
			node.append(modeNote, grid);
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
					const latest = summary || scope;
					if (sequence !== seq || !node.isConnected || revision !== latest?.scope_revision ||
						current.mode !== latest?.mode || (result.mode != null && result.mode !== current.mode) ||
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
			let displayedMode = summary?.mode;
			details = { node, refresh: latest => {
				if (!latest)
					return;
				const modeChanged = displayedMode !== latest.mode;
				displayedMode = latest.mode;
				modeNote.hidden = latest.mode !== 'tcp';
				return Promise.all(panels.filter(p => modeChanged || p.live()).map(p => p.read(latest)));
			} };
			return refresh();
		};
		const renderSettings = (readonly) => {
			const node = E('div', { class: 'dante-traffic-settings' });
			const render = () => {
				if (!scope || scope.error) {
					settingsPanel.update = null;
					settingsPanel.checkMode = null;
					settingsPanel.save = null;
					node.replaceChildren(field(_('Collection mode'), E('div', { style: dependencyErrorStyle }, message(scope?.error))));
					return;
				}
				const draft = uci.get('dante', 'traffic') || {};
				const saved = {
					mode: draft.mode === 'tcp' ? 'tcp' : 'cgroup',
					zones: L.toArray(draft.zones), devices: L.toArray(draft.devices),
					minute_retention_days: Number(draft.minute_retention_days || 7),
					hour_retention_days: Number(draft.hour_retention_days || 30)
				};
				const enableLabel = _('Enable traffic statistics');
				const enabled = new ui.Checkbox(draft.enabled || '0', {
					id: 'dante-traffic-enabled', value_enabled: '1', value_disabled: '0', disabled: readonly
				});
				const enableNode = enabled.render();
				enableNode.querySelector('input').setAttribute('aria-label', enableLabel);
				const mode = E('select', { class: 'cbi-input-select', disabled: readonly },
					Object.entries(modeNames).map(([value, label]) => E('option',
						{ value }, label)));
				mode.value = saved.mode;
				const pickers = new form.JSONMap({ scope: { '.type': 'filter' } });
				const section = pickers.section(form.NamedSection, 'scope', 'filter');
				const zoneOption = section.option(widgets.ZoneSelect, 'zones');
				zoneOption.zones = firewallZones;
				zoneOption.networks = networks;
				const zones = scopePicker(zoneOption, saved.zones, selectedSet([...scope.choices.zones, ...saved.zones]),
					readonly, name => E('strong', { class: 'zonebadge', style: firewall.getZoneColorStyle(name) }, name));
				const deviceKeys = [...scope.choices.devices, ...scope.choices.interfaces.map(name => '@' + name), ...saved.devices];
				const deviceOption = section.option(widgets.DeviceSelect, 'devices');
				deviceOption.networks = networks;
				deviceOption.devices = networkDevices;
				const devices = scopePicker(deviceOption, saved.devices, selectedSet(deviceKeys), readonly, scopeOption);
				const retention = initial => E('input', { type: 'number', min: 1, max: 2147483647, step: 1,
					class: 'cbi-input-text', value: initial, disabled: readonly });
				const minutes = retention(saved.minute_retention_days);
				const hours = retention(saved.hour_retention_days);
				const result = E('div', { role: 'status' });
				const modeStatus = E('div', { id: 'dante-traffic-mode-check', role: 'status', hidden: '' });
				let checkSequence = 0;
				const showModeCheck = (checked, outcome) => {
					if (checked !== mode.value)
						return;
					const error = outcome?.error;
					modeStatus.style.cssText = error ? dependencyErrorStyle : '';
					modeStatus.textContent = error ? message(error) :
						checked === 'tcp' && outcome?.conntrack === false ? tcpApproximateNote : '';
					modeStatus.hidden = !modeStatus.textContent;
				};
				const checkSelected = async () => {
					const checked = mode.value;
					const sequence = ++checkSequence;
					showModeCheck(checked, null);
					const outcome = await checkMode(checked).catch(() => ({ error: 'probe_failed' }));
					if (sequence === checkSequence && mode.isConnected)
						showModeCheck(checked, outcome);
				};
				const submit = async (operation, clearing = false) => {
					if (applying || readonly)
						return;
					applying = true;
					update(scope);
					result.textContent = '';
					try {
						const outcome = await operation();
						if (outcome.error)
							result.textContent = message(outcome.error);
						else if (clearing)
							result.textContent = outcome.cleanup_error ? message('storage_error') : _('Traffic history cleared.');
					}
					catch (error) {
						result.textContent = [message('traffic_rpc_failed'), error?.message].filter(Boolean).join(' · ');
					}
					finally {
						applying = false;
						update(scope);
						await refresh();
					}
				};
				const restart = E('button', {
					type: 'button', class: 'btn cbi-button cbi-button-action', disabled: readonly,
					title: _('Restart traffic collection using the saved settings.'),
					click: () => submit(() => trafficAction('restart'))
				}, _('Restart'));
				const stop = E('button', {
					type: 'button', class: 'btn cbi-button cbi-button-neutral', disabled: readonly,
					title: _('Stop traffic collection and keep the saved history.'),
					click: () => submit(() => trafficAction('stop'))
				}, _('Stop'));
				const clearLabel = _('Clear traffic history');
				const clear = E('button', { type: 'button', class: 'btn cbi-button-negative', disabled: readonly, click: () => {
					if (applying || readonly)
						return;
					ui.showModal(clearLabel, [
						E('p', {}, _('This permanently clears traffic history and totals for every instance in both modes. The collection settings and its on or off state are kept.')),
						E('div', { class: 'right' }, [E('button', { type: 'button', class: 'btn', click: ui.hideModal }, _('Cancel')), ' ',
							E('button', { type: 'button', class: 'btn cbi-button-negative', click: () => {
								ui.hideModal();
								return submit(clearHistory, true);
							} }, clearLabel)])
					]);
				} }, clearLabel);
				const filters = E('div', {}, [
					field(_('Firewall zones'), zones.node), field(_('Network devices / interfaces'), devices.node)
				]);
				const description = E('div', {
					id: 'dante-traffic-mode-description',
					style: 'margin-top:.35rem;font-size:.875em;line-height:1.4;max-width:64ch;overflow-wrap:anywhere'
				});
				const updateMode = () => {
					filters.hidden = mode.value === 'tcp';
					description.textContent = filters.hidden ? tcpModeNote + ' ' + tcpScopeNote :
						_('Traffic is counted once when it matches any selected zone, device or interface. Leave both fields empty to count all instance traffic.');
				};
				mode.setAttribute('aria-describedby', 'dante-traffic-mode-description dante-traffic-mode-check');
				mode.addEventListener('change', () => {
					updateMode();
					checkSelected();
				});
				updateMode();
				const info = E('div', { 'data-traffic-scope': '' });
				let workerUnavailable = false;
				const update = current => {
					const unavailable = readonly || applying || !!current.error;
					restart.style.display = stop.style.display = enabled.isChecked() ? '' : 'none';
					restart.disabled = unavailable || !current.enabled || !current.parent_enabled || !current.parent_running;
					stop.disabled = unavailable || !current.worker_running;
					clear.disabled = unavailable;
					scopeInfo(info, current);
					if (current.error) {
						checkSequence++;
						showModeCheck(mode.value, current);
					}
					else if (workerUnavailable && node.closest('[data-tab="traffic"][data-tab-active="true"]'))
						checkSelected();
					workerUnavailable = !!current.error;
				};
				settingsPanel.update = update;
				settingsPanel.checkMode = checkSelected;
				settingsPanel.save = async () => {
					if (readonly)
						return;
					if (!minutes.checkValidity() || !hours.checkValidity())
						throw new Error(message('invalid_retention'));
					const next = {
						enabled: enabled.isChecked(), mode: mode.value,
						zones: mode.value === 'tcp' ? saved.zones : zones.value(),
						devices: mode.value === 'tcp' ? saved.devices : devices.value(),
						minute_retention_days: minutes.valueAsNumber, hour_retention_days: hours.valueAsNumber
					};
					const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
					const changed = next.enabled !== scope.enabled || next.mode !== scope.requested_mode ||
						next.minute_retention_days !== scope.minute_retention_days || next.hour_retention_days !== scope.hour_retention_days ||
						!sameList(next.zones, scope.zones) || !sameList(next.devices, scope.devices);
					if (changed) {
						const outcome = await validateSettings(next.enabled, next.mode, next.zones, next.devices,
							next.minute_retention_days, next.hour_retention_days);
						if (outcome.error)
							throw new Error([message(outcome.error), outcome.selection, outcome.diagnostic].filter(Boolean).join(' · '));
					}
					if (!uci.get('dante', 'traffic')) {
						if (!changed)
							return;
						uci.add('dante', 'traffic', 'traffic');
					}
					for (const [key, value] of Object.entries(next)) {
						const option = key === 'enabled' ? (value ? '1' : '0') :
							Array.isArray(value) ? (value.length ? value : null) : String(value);
						uci.set('dante', 'traffic', key, option);
					}
				};
				enableNode.addEventListener('change', () => update(scope));
				update(scope);
				node.replaceChildren(E('style', {}, `
					.dante-traffic-settings .cbi-value {
						display: grid; grid-template-columns: min(30%, 16rem) minmax(0, 1fr);
						align-items: start; gap: .35rem 1rem;
					}
					.dante-traffic-settings .cbi-value > .cbi-value-title {
						float: none; width: auto; text-align: end; margin-inline: 0; padding-inline: 0;
					}
					.dante-traffic-settings .cbi-value > .cbi-value-field {
						width: auto; min-width: 0; margin-inline: 0; padding-inline: 0;
					}
					@media (max-width: 600px) {
						.dante-traffic-settings .cbi-value { grid-template-columns: minmax(0, 1fr); }
						.dante-traffic-settings .cbi-value > .cbi-value-title { text-align: start; }
					}
				`), field(enableLabel, enableNode), field(_('Collection mode'), mode, E('div', {}, [description, modeStatus])),
					filters,
					field(_('Minute retention (days)'), minutes), field(_('Hourly retention (days)'), hours),
					field(_('Status'), E('div', {}, [
						info, result,
						E('div', { style: 'display:flex;gap:.5em;flex-wrap:wrap;margin-top:.55rem' }, [restart, stop, clear])
					])));
				if (node.closest('[data-tab="traffic"][data-tab-active="true"]'))
					checkSelected();
			};
			settingsPanel = { node, render };
			render();
			return node;
		};
		return { refresh, renderSettings, saveSettings: () => settingsPanel?.save?.(), checkSelectedMode: () => settingsPanel?.checkMode?.(), cell: (id, title) => {
			const link = E('a', { href: '#', 'data-dante-traffic': id, click: event => {
				event.preventDefault();
				return open(id, title);
			} });
			fillCell(link, id);
			return link;
		} };
	}
});
