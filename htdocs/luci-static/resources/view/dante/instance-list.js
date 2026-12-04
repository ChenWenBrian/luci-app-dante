'use strict';
'require view';
'require dom';
'require form';
'require network';
'require poll';
'require rpc';
'require uci';
'require ui';
'require validation';
'require tools.widgets as widgets';

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} }
});

function getService() {
	return callServiceList('dante').catch(() => null);
}

function getFamily(instance) {
	return instance.family || (/^ipv[46]$/.test(instance['.name']) ? instance['.name'] : 'any');
}

function normalizeBind(address) {
	if (!address || address === 'any')
		return 'any';

	if (address.includes(':')) {
		try {
			return new URL('http://[' + address + ']/').hostname.slice(1, -1);
		}
		catch (error) {
			return address;
		}
	}

	return address;
}

function instanceName(instance) {
	const bind = normalizeBind(instance.bind);
	const family = getFamily(instance);
	const port = Number(instance.port || 1080);

	return instance.name?.trim() || [
		bind === 'any' ? null : bind,
		port,
		family === 'any' ? null : family
	].filter(value => value != null).join('-');
}

function bindsConflict(first, second) {
	if (first === second || first === 'any' || second === 'any')
		return true;

	if (first.includes(':') !== second.includes(':'))
		return false;

	return [first, second].some(bind => bind === '0.0.0.0' || bind === '::');
}

function ruleAddress(section, option, title) {
	const field = section.taboption('rules', form.Value, option, title);
	field.modalonly = true;
	field.default = '0/0';
	field.placeholder = '0/0';
	field.datatype = 'or("0/0",ipaddr,cidr)';
}

function updateState(node, id, service) {
	const status = service?.dante?.instances?.[id];
	const enabled = uci.get('dante', 'global', 'enabled') === '1' &&
		uci.get('dante', id, 'enabled') !== '0';

	if (status?.running) {
		node.textContent = status.pid ? _('Running (PID %s)').format(status.pid) : _('Running');
	}
	else {
		node.textContent = !enabled ? _('Disabled') : service == null ? _('Unknown') : _('Stopped');
	}
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('dante'),
			network.getDevices(),
			getService()
		]);
	},

	render: function(data) {
		const devices = data[1];
		let service = data[2];
		const m = new form.Map('dante', _('Dante SOCKS'));
		let s = m.section(form.NamedSection, 'global', 'global', _('Global settings'));
		s.anonymous = true;

		let o = s.option(form.Flag, 'enabled', _('Enable Dante'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('The proxy does not require authentication. Restrict access with the OpenWrt firewall.');

		s = m.section(form.GridSection, 'socks', _('Instances'));
		s.anonymous = true;
		s.addremove = true;
		s.tab('general', _('General'));
		s.tab('rules', _('Access rules'),
			_('Use an IP address, a CIDR, or 0/0 to match both IPv4 and IPv6.'));
		s.modaltitle = _('SOCKS instance');
		const addInstance = s.handleAdd.bind(s);
		s.handleAdd = function(ev) {
			// Named sections keep the procd IDs stable when another row is removed.
			const prefix = 'socks_' + Date.now().toString(36);
			let id = prefix;
			for (let suffix = 1; uci.get('dante', id); suffix++)
				id = prefix + '_' + suffix;
			return addInstance(ev, id);
		};

		o = s.taboption('general', form.Value, 'name', _('Name'));
		o.textvalue = id => E('span', {}, instanceName(uci.get('dante', id)));

		const nameHelp = _('Leave empty to derive the name from the listening address, port and outbound address family.');
		const renderHeaders = s.renderHeaderRows.bind(s);
		s.renderHeaderRows = function(...args) {
			const headers = renderHeaders(...args);
			headers.querySelector('.cbi-section-table-titles > th')?.append(' ', E('span', {
				'class': 'cbi-tooltip-container', 'tabindex': 0,
				'data-tooltip': nameHelp, 'aria-label': nameHelp,
				'style': 'display:inline-block;width:1.2em;line-height:1.2em;text-align:center;border:1px solid;border-radius:50%;font-size:.8em'
			}, '?'));
			return headers;
		};

		o = s.option(form.DummyValue, '_state', _('Status'));
		o.modalonly = false;
		o.textvalue = id => {
			const node = E('span', { 'data-dante-state': id });
			updateState(node, id, service);
			return node;
		};

		o = s.taboption('general', form.RichListValue, 'bind', _('Listen address'));
		o.default = 'any';
		o.value('any', _('Any address (IPv4 and IPv6)'));
		o.rmempty = false;
		o.textvalue = id => {
			const address = uci.get('dante', id, 'bind') || 'any';
			return address === 'any' ? _('Any address (IPv4 and IPv6)') : address;
		};
		const offered = new Set();
		for (const device of devices) {
			const addresses = device.getIPAddrs().concat(device.getIP6Addrs());
			for (const cidr of addresses) {
				const address = normalizeBind(cidr.split('/')[0]);
				// A link-local address needs a scope, which a bare IP does not carry.
				if ((validation.parseIPv6(address)?.[0] >> 6) === 0x3fa || offered.has(address))
					continue;
				offered.add(address);
				o.value(address, address, device.getName());
			}
		}

		o = s.taboption('general', form.Value, 'port', _('Listen port'));
		o.default = '1080';
		o.rmempty = false;
		o.datatype = 'and(uinteger,range(1,65535))';
		o.textvalue = id => uci.get('dante', id, 'port') || '1080';

		o = s.taboption('general', widgets.DeviceSelect, 'external', _('Outbound device'));
		o.default = '@wan';
		o.rmempty = false;
		o.nocreate = true;
		o.textvalue = id => {
			const value = uci.get('dante', id, 'external') || '@wan';
			return value.startsWith('@') ? _('%s (OpenWrt interface)').format(value.slice(1)) : value;
		};
		o.renderWidget = function(id, index, cfgvalue) {
			const node = widgets.DeviceSelect.prototype.renderWidget.call(this, id, index, cfgvalue);
			const value = cfgvalue ?? this.default;
			const dropdown = dom.findClassInstance(node);
			// Keep the saved value selectable if its device is temporarily missing.
			if (value && dropdown.getValue() !== value) {
				dropdown.addChoices([value]);
				dropdown.setValue(value);
			}
			return node;
		};

		const families = {
			any: _('Any (IPv4 and IPv6)'),
			ipv4: _('IPv4 only'),
			ipv6: _('IPv6 only')
		};
		o = s.taboption('general', form.ListValue, 'family', _('Outbound address family'));
		o.default = 'any';
		o.rmempty = false;
		for (const family of Object.keys(families))
			o.value(family, families[family]);
		o.cfgvalue = id => getFamily(uci.get('dante', id));
		o.textvalue = id => families[getFamily(uci.get('dante', id))];

		o = s.taboption('general', form.Flag, 'enabled', _('Enable instance'));
		o.modalonly = true;
		o.default = '1';
		o.rmempty = false;

		ruleAddress(s, 'client_from', _('Client pass — from'));
		ruleAddress(s, 'client_to', _('Client pass — to'));
		ruleAddress(s, 'socks_from', _('SOCKS pass — from'));
		ruleAddress(s, 'socks_to', _('SOCKS pass — to'));

		s.addModalOptions = function(section, id) {
			const field = section.children.find(option => option.option === 'bind');
			const saved = uci.get('dante', id, 'bind');
			if (saved && !field.keylist.includes(saved)) {
				field.keylist = field.keylist.slice();
				field.vallist = field.vallist.slice();
				field.value(saved, saved);
			}
		};

		const saveModal = s.handleModalSave.bind(s);
		s.handleModalSave = function(modalMap, ev) {
			const id = modalMap.section;
			const value = key => modalMap.lookupOption(key, id)[0].formvalue(id);
			const port = Number(value('port'));
			const bind = normalizeBind(value('bind'));
			const content = this.getActiveModalMap();
			content.querySelector('[data-dante-conflict]')?.remove();

			if (value('enabled') === '1' && port > 0) {
				const conflict = uci.sections('dante', 'socks').find(instance =>
					instance['.name'] !== id && instance.enabled !== '0' &&
					Number(instance.port || 1080) === port &&
					bindsConflict(bind, normalizeBind(instance.bind)));
				if (conflict) {
					content.prepend(E('p', {
						'class': 'alert-message warning', 'role': 'alert', 'data-dante-conflict': ''
					},
						_('The listening address and port overlap with instance “%s”.')
							.format(instanceName(conflict))));
					return Promise.resolve();
				}
			}
			return saveModal(modalMap, ev);
		};

		const removeInstance = s.handleRemove.bind(s);
		s.handleRemove = function(id, ev) {
			const confirm = () => {
				ui.hideModal();
				return removeInstance(id, ev);
			};
			ui.showModal(_('Delete instance'), [
				E('p', {}, _('Delete instance “%s”?').format(instanceName(uci.get('dante', id)))),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
					' ',
					E('button', { 'class': 'btn cbi-button cbi-button-negative',
						'click': ui.createHandlerFn(s, confirm) }, _('Delete'))
				])
			]);
		};

		return m.render().then(node => {
			poll.add(() => getService().then(result => {
				service = result;
				for (const cell of node.querySelectorAll('[data-dante-state]'))
					updateState(cell, cell.dataset.danteState, service);
			}), 5);
			return node;
		});
	}
});
