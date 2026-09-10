'use strict';
'require view';
'require rpc';
'require uci';
'require poll';

var callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} }
});

function instancePid(instance) {
	var value;

	if (!instance)
		return '-';

	value = instance.pid != null ? instance.pid : instance.pids;
	if (Array.isArray(value))
		return value.length ? value.join(', ') : '-';

	return value != null ? String(value) : '-';
}

function stateFor(serviceData, name, enabled) {
	var instance;

	if (!enabled)
		return { label: _('Disabled'), color: '#777' };

	if (serviceData == null)
		return { label: _('Unknown'), color: '#c60' };

	instance = serviceData.dante && serviceData.dante.instances &&
		serviceData.dante.instances[name];

	if (instance && instance.running)
		return { label: _('Running'), color: '#198754', pid: instancePid(instance) };

	return { label: _('Stopped'), color: '#b00', pid: '-' };
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('dante'),
			callServiceList('dante').catch(function() { return null; })
		]);
	},

	render: function(data) {
		var globalEnabled = uci.get('dante', 'global', 'enabled') === '1';
		var definitions = [
			{
				name: 'ipv4',
				title: _('IPv4 SOCKS'),
				enabled: globalEnabled && uci.get('dante', 'ipv4', 'enabled') === '1',
				bind: uci.get('dante', 'ipv4', 'bind') || '0.0.0.0',
				port: uci.get('dante', 'ipv4', 'port') || '5104',
				external: uci.get('dante', 'ipv4', 'external') || 'wan'
			},
			{
				name: 'ipv6',
				title: _('IPv6 SOCKS'),
				enabled: globalEnabled && uci.get('dante', 'ipv6', 'enabled') === '1',
				bind: uci.get('dante', 'ipv6', 'bind') || '0.0.0.0',
				port: uci.get('dante', 'ipv6', 'port') || '5106',
				external: uci.get('dante', 'ipv6', 'external') || 'wan.58'
			}
		];
		var cells = {};
		var table = E('table', { 'class': 'table cbi-section-table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Instance')),
				E('th', { 'class': 'th' }, _('State')),
				E('th', { 'class': 'th' }, _('PID')),
				E('th', { 'class': 'th' }, _('Listen')),
				E('th', { 'class': 'th' }, _('External device'))
			])
		]);

		definitions.forEach(function(definition) {
			cells[definition.name] = {
				state: E('span'),
				pid: E('span')
			};
			table.appendChild(E('tr', { 'class': 'tr cbi-section-table-row' }, [
				E('td', { 'class': 'td' }, definition.title),
				E('td', { 'class': 'td' }, cells[definition.name].state),
				E('td', { 'class': 'td' }, cells[definition.name].pid),
				E('td', { 'class': 'td' }, '%s:%s'.format(definition.bind, definition.port)),
				E('td', { 'class': 'td' }, definition.external)
			]));
		});

		function update(serviceData) {
			definitions.forEach(function(definition) {
				var state = stateFor(serviceData, definition.name, definition.enabled);
				var stateCell = cells[definition.name].state;
				var pidCell = cells[definition.name].pid;

				stateCell.textContent = state.label;
				stateCell.style.color = state.color;
				stateCell.style.fontWeight = 'bold';
				pidCell.textContent = state.pid || '-';
			});
		}

		update(data[1]);
		poll.add(function() {
			return callServiceList('dante').then(update).catch(function() { update(null); });
		}, 5);

		return E([], [
			E('h2', {}, _('Dante SOCKS Status')),
			E('p', {}, _('The status is refreshed every five seconds.')),
			table
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
