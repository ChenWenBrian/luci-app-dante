'use strict';
'require view';
'require dom';
'require form';
'require fs';
'require network';
'require poll';
'require rpc';
'require uci';
'require ui';
'require validation';
'require tools.widgets as widgets';
'require view.dante.traffic as traffic';

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} },
	reject: true
});

const listAccounts = rpc.declare({ object: 'dante-accounts', method: 'list', reject: true });
const createAccount = rpc.declare({
	object: 'dante-accounts', method: 'create', params: ['username', 'password', 'description'], reject: true
});
const removeAccount = rpc.declare({
	object: 'dante-accounts', method: 'remove', params: ['username'], reject: true
});
const updateAccount = rpc.declare({
	object: 'dante-accounts', method: 'edit', params: ['username', 'password', 'description'], reject: true
});
const usernameHelp = _('Use 1–32 lowercase letters, digits, underscores or hyphens, starting with a letter or underscore.');
const passwordRule = _('Use 6–32 printable ASCII characters.');

async function getAccounts() {
	try {
		const result = await listAccounts();
		return result.result === 'ok' ? result : null;
	}
	catch (error) {
		return null;
	}
}

function getService() {
	return callServiceList('dante').catch(() => null);
}

function getInfo(field) {
	return fs.exec('/bin/sh', ['/usr/libexec/dante-info.sh', field])
		.then(result => result.code === 0 ? result.stdout?.trim() || '' : '')
		.catch(() => '');
}

async function getNetworkStates() {
	const output = await getInfo('network');
	return new Map(output.split('\n').filter(Boolean).map(line => {
		const [id, state, reason] = line.split(' ');
		return [id, { state, reason }];
	}));
}

function readLog(node) {
	return fs.exec_direct('/bin/sh', ['/usr/libexec/dante-log.sh']).then(log => {
		node.textContent = log.trim() || _('No Dante log entries.');
	}).catch(error => {
		node.textContent = _('Unable to read Dante logs: %s').format(error.message);
	});
}

function globalEnabled() {
	return uci.get('dante', 'global', 'enabled') === '1';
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
	const address = bind.includes(':') ? '[' + bind + ']' : bind;

	return instance.name?.trim() || (bind === 'any' ? '' : address + ':') + port +
		(family === 'any' ? '' : '.' + family);
}

function bindsConflict(first, second) {
	if (first === second || first === 'any' || second === 'any')
		return true;

	if (first.includes(':') !== second.includes(':'))
		return false;

	return [first, second].some(bind => bind === '0.0.0.0' || bind === '::');
}

function accountError(result) {
	return ({
		invalid_username: usernameHelp,
		invalid_password: passwordRule,
		invalid_description: _('Enter a single-line description of at most 240 UTF-8 bytes.'),
		password_changed: _('The password changed, but the description could not be saved.'),
		exists: _('That username is already in use.'),
		missing: _('This Dante account no longer exists.'),
		missing_tools: _('Install the missing account management packages and refresh the list.'),
		login_account: _('This account is linked to a LuCI login.'),
		in_use: _('Remove this account from all instances and apply the settings before deleting it.')
	})[result] || _('Unable to manage Dante accounts.');
}

function authOptions(section) {
	const method = section.taboption('advanced', form.ListValue, 'auth', _('Authentication method'));
	method.modalonly = true;
	method.default = 'none';
	method.rmempty = false;
	method.value('none', _('No authentication'));
	method.value('username', _('Username and password'));
	method.cfgvalue = id => {
		const saved = uci.get('dante', id, 'auth');
		if (!saved || saved === 'inherit')
			return (uci.get('dante', 'global', 'auth') || 'none') === 'none' ? 'none' : 'username';
		return saved === 'none' ? 'none' : 'username';
	};
	// Normalize legacy settings even if the selected method looks unchanged.
	method.forcewrite = true;

	const users = section.taboption('advanced', form.MultiValue, 'auth_user', _('Allowed accounts'));
	users.modalonly = true;
	users.rmempty = false;
	users.depends('auth', 'username');
	users.description = _('Select accounts created in Account settings.');
	users.renderWidget = function(id, index, cfgvalue) {
		// LuCI's MultiValue cannot render a dropdown without choices.
		if (!this.keylist?.length)
			return E('em', {}, _('No Dante accounts.'));
		return form.MultiValue.prototype.renderWidget.call(this, id, index, cfgvalue);
	};
}

function ruleAddress(section, option, title, description) {
	const field = section.taboption('advanced', form.Value, option, title, description);
	field.modalonly = true;
	field.default = '0/0';
	field.placeholder = '0/0';
	field.datatype = 'or("0/0",ipaddr,cidr)';
}

function updateState(node, id, service, networkState, readonly, busy) {
	const status = service?.dante?.instances?.[id];
	const enabled = globalEnabled() && uci.get('dante', id, 'enabled') !== '0';
	const label = node.firstElementChild;
	const button = node.lastElementChild;
	const waiting = enabled && networkState?.state === 'waiting';
	const error = enabled && networkState?.state === 'error';

	label.removeAttribute('title');
	if (waiting) {
		const reason = {
			no_device: _('Outbound device is not ready.'),
			no_address: _('Outbound device has no usable address for the selected family.'),
			no_listener: _('Listening address is not available.'),
			bind_pending: _('Dante cannot bind the address yet.')
		}[networkState.reason];
		label.textContent = _('Waiting for network');
		label.style.color = '#a36206';
		if (reason)
			label.title = reason;
	}
	else if (error) {
		label.textContent = _('Configuration error');
		label.title = _('Check the Dante logs.');
		label.style.color = '#bc2727';
	}
	else if (status?.running) {
		label.textContent = status.pid ? _('Running (PID %s)').format(status.pid) : _('Running');
		label.style.color = '#16803d';
	}
	else {
		label.textContent = !enabled ? _('Disabled') : service == null ? _('Unknown') : _('Stopped');
		label.style.color = !enabled ? '#68717d' : service == null ? '#a36206' : '#bc2727';
	}
	button.dataset.action = status?.running || waiting ? 'stop' : 'start';
	button.textContent = status?.running || waiting ? _('Stop') : _('Start');
	button.style.display = !readonly && service != null && (status?.running || enabled) ? '' : 'none';
	button.disabled = busy;
}

function hasRunningInstances(service) {
	return Object.entries(service?.dante?.instances ?? {}).some(([id, instance]) => !id.startsWith('.') && instance.running);
}

function updateOverview(node, service, uptime, networkStates, readonly, busy) {
	const running = hasRunningInstances(service);
	const active = running || service?.dante?.instances?.['.network']?.running;
	const waiting = globalEnabled() && Array.from(networkStates.values()).some(entry => entry.state === 'waiting');
	const label = node.firstElementChild;
	label.textContent = running ? (/^\d+$/.test(uptime) ? _('Running for %t').format(Number(uptime)) : _('Running')) :
		!globalEnabled() ? _('Disabled') : waiting ? _('Waiting for network') : service == null ? _('Unknown') : _('Stopped');
	for (const button of node.querySelectorAll('[data-service-action]')) {
		const start = button.dataset.serviceAction === 'start';
		button.style.display = !readonly && service != null && (start ? !active && globalEnabled() : active) ? '' : 'none';
		button.disabled = busy;
	}
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('dante'),
			network.getDevices(),
			getService(),
			getInfo('version'),
			getInfo('uptime'),
			getAccounts(),
			getNetworkStates(),
			traffic.load()
		]);
	},

	render: function(data) {
		const devices = data[1];
		let service = data[2];
		const version = data[3];
		let uptime = data[4];
		let accounts = data[5];
		let networkStates = data[6];
		const availableAccounts = () => accounts?.accounts || [];
		const m = new form.Map('dante', _('Dante Socks'));
		const trafficView = traffic.create(data[7], () => m.root);
		const busy = new Set();
		let serviceBusy = false;
		let refreshSequence = 0;
		const renderStatus = () => {
			const overview = m.root.querySelector('[data-dante-overview]');
			if (overview)
				updateOverview(overview, service, uptime, networkStates, m.readonly, serviceBusy || busy.size > 0);
			for (const cell of m.root.querySelectorAll('[data-dante-state]')) {
				const id = cell.dataset.danteState;
				updateState(cell, id, service, networkStates.get(id), m.readonly, serviceBusy || busy.has(id));
			}
		};
		const refreshState = async () => {
			const sequence = ++refreshSequence;
			const [result, states] = await Promise.all([getService(), getNetworkStates()]);
			const elapsed = hasRunningInstances(result) ? await getInfo('uptime') : '';
			if (sequence === refreshSequence) {
				service = result;
				networkStates = states;
				uptime = elapsed;
				renderStatus();
			}
		};
		const runAction = async (args, errorMessage) => {
			try {
				const result = await fs.exec('/etc/init.d/dante', args);
				if (result.code === 0)
					return;
			}
			catch (error) {
				// A transport failure and a failed service action have the same UI.
			}
			ui.addNotification(null, E('p', {}, errorMessage), 'error');
		};
		let s = m.section(form.NamedSection, 'global', 'global');
		s.anonymous = true;
		s.tab('info', _('Information'));
		s.tab('settings', _('Global settings'));
		s.tab('accounts', _('Account settings'));
	s.tab('traffic', _('Traffic statistics'));
		s.tab('logs', _('Logs'));

		let o = s.taboption('info', form.DummyValue, '_version', _('Version'));
		o.cfgvalue = () => version || _('Unknown');

		o = s.taboption('info', form.Flag, 'enabled', _('Enable Dante'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('Restrict proxy access to trusted networks using the OpenWrt firewall.');

		o = s.taboption('info', form.DummyValue, '_service', _('Status'));
		o.renderWidget = () => {
			const actions = [['start', _('Start')], ['restart', _('Restart')], ['stop', _('Stop')]];
			const buttons = actions.map(([action, title]) => E('button', {
				'type': 'button',
				'class': action === 'stop' ? 'btn cbi-button cbi-button-neutral' : 'btn cbi-button cbi-button-action',
				'data-service-action': action,
				'click': async () => {
					if (serviceBusy || busy.size)
						return;
					serviceBusy = true;
					renderStatus();
					try {
						await runAction([action], _('Unable to change the Dante service state. Check the Dante logs.'));
					}
					finally {
						serviceBusy = false;
						await Promise.all([refreshState(), trafficView.refresh()]);
					}
				}
			}, title));
			const node = E('div', { 'data-dante-overview': '' }, [
				E('strong'),
				E('div', { 'style': 'display:flex;gap:.5em;flex-wrap:wrap' }, buttons)
			]);
			updateOverview(node, service, uptime, networkStates, m.readonly, serviceBusy || busy.size > 0);
			return node;
		};

		const networkOptions = [
			['network_retry_interval', _('Fast retry interval'), '5', 1, 300, _('Seconds between fast retries while an instance is waiting for the network.')],
			['network_retry_count', _('Fast retry count'), '6', 0, 60, _('Retries after the first failed check. Set to 0 to skip fast retries.')],
			['network_check_interval', _('Fallback check interval'), '30', 1, 3600, _('Seconds between shared network checks outside the fast retry period.')]
		];
		for (const [key, title, initial, min, max, description] of networkOptions) {
			o = s.taboption('settings', form.Value, key, title, description);
			o.default = initial;
			o.datatype = 'and(uinteger,range(%d,%d))'.format(min, max);
		}
		o = s.taboption('traffic', form.DummyValue, '_traffic_settings');
		o.renderWidget = () => trafficView.renderSettings(m.readonly);
		o.parse = () => trafficView.saveSettings();

		o = s.taboption('accounts', form.DummyValue, '_accounts');
		o.renderWidget = () => {
			const node = E('div');
			const refreshAccounts = async () => {
				accounts = await getAccounts();
				showAccounts();
			};
			const run = async (action, showError) => {
				try {
					const result = await action();
					if (result.result !== 'ok') {
						showError(result.result);
						return;
					}
					await refreshAccounts();
					ui.hideModal();
				}
				catch (exception) {
					showError();
				}
			};
			const dialog = (title, fields, label, action, fieldError, ...modalClasses) => {
				const error = E('p', { role: 'alert', 'style': 'color:#bc2727', hidden: '' });
				const showError = result => {
					error.hidden = fieldError?.(result) || false;
					error.textContent = error.hidden ? '' : accountError(result);
				};
				ui.showModal(title, [
					...fields, error,
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', 'type': 'button', 'click': ui.hideModal }, _('Cancel')), ' ',
						E('button', { 'class': 'btn cbi-button cbi-button-action', 'type': 'button',
							'click': ui.createHandlerFn(this, () => run(action, showError)) }, label)
					])
				], ...modalClasses);
			};
			const accountDialog = async account => {
				const name = account?.username;
				const canChangePassword = !accounts?.missing?.length;
				const details = new form.JSONMap({ account: {
					username: name || '', description: account?.description || ''
				} });
				const section = details.section(form.NamedSection, 'account', 'account');
				const user = section.option(form.Value, 'username', _('Username'), name ? '' : usernameHelp);
				user.readonly = Boolean(name);
				user.placeholder = 'alice';
				const passwordHelp = !canChangePassword ? accountError('missing_tools') :
					[passwordRule, name ? _('Leave blank to keep the current password.') : ''].filter(Boolean).join(' ');
				const password = section.option(form.Value, 'password', _('Password'), passwordHelp);
				password.password = true;
				password.readonly = !canChangePassword;
				const description = section.option(form.Value, 'description', _('Description'),
					_('Optional. Describe where or why this account is used.'));
				const fields = await details.render();
				// LuCI switches the input type to password on the next animation frame.
				const passwordInput = fields.querySelector('input.cbi-input-password');
				if (passwordInput) {
					passwordInput.autocomplete = 'new-password';
				}
				const invalidFields = { invalid_username: user, exists: user, invalid_password: password, invalid_description: description };
				let clearFieldError = () => {};
				const showFieldError = result => {
					clearFieldError();
					const option = invalidFields[result];
					if (!option)
						return false;
					const field = fields.querySelector('[data-field="' + option.cbid('account') + '"] .cbi-value-field');
					const input = field?.querySelector('input');
					if (!input || input.disabled)
						return false;
					const describedBy = input.getAttribute('aria-describedby');
					const message = E('div', { id: input.id + '-error', 'class': 'cbi-value-description dante-field-error', role: 'alert' },
						accountError(result));
					clearFieldError = () => {
						input.removeAttribute('aria-invalid');
						if (describedBy)
							input.setAttribute('aria-describedby', describedBy);
						else
							input.removeAttribute('aria-describedby');
						message.remove();
						input.removeEventListener('input', clearFieldError);
					};
					input.setAttribute('aria-invalid', 'true');
					input.setAttribute('aria-describedby', [describedBy, message.id].filter(Boolean).join(' '));
					input.addEventListener('input', clearFieldError, { once: true });
					field.append(message);
					input.focus();
					return true;
				};
				const submit = name ? updateAccount : createAccount;
				dialog(name ? _('Edit account') : _('Create account'), [
					E('style', {}, `
						#modal_overlay .modal.cbi-modal.dante-account-form {
							position: fixed; top: 50%; left: 50%; right: auto; bottom: auto;
							transform: translate(-50%, -50%); margin: 0; box-sizing: border-box;
							width: 46rem; min-width: 0; max-width: calc(100vw - 2rem);
							max-height: calc(100vh - 2rem); overflow: auto;
						}
						.dante-account-form .dante-account-fields { max-width: 32rem; margin-inline: auto; }
						.dante-account-form .cbi-value {
							display: grid; grid-template-columns: 8rem minmax(0, 1fr);
							align-items: start; gap: .4rem 1rem;
						}
						.dante-account-form .cbi-value > .cbi-value-title {
							float: none; width: auto; text-align: right; margin-inline: 0; padding-inline: 0;
						}
						.dante-account-form .cbi-value > .cbi-value-field {
							width: auto; min-width: 0; margin-inline: 0; padding-inline: 0;
						}
						.dante-account-form .cbi-value-field input,
						.dante-account-form .cbi-value-field .control-group { width: 100%; min-width: 0; }
						.dante-account-form .control-group input { flex: 1; }
						.dante-account-form input[aria-invalid="true"] { border-color: #bc2727; }
						.dante-account-form .dante-field-error { color: #bc2727; }
						@media (max-width: 480px) {
							.dante-account-form .cbi-value { grid-template-columns: minmax(0, 1fr); }
							.dante-account-form .cbi-value > .cbi-value-title { text-align: left; }
						}
					`), E('div', { 'class': 'dante-account-fields' }, fields)
				], name ? _('Save') : _('Create'), () => {
					clearFieldError();
					const secret = canChangePassword ? password.formvalue('account') || '' : '';
					if ((!name || secret) && (secret.length < 6 || secret.length > 32 || /[^\x20-\x7e]/.test(secret)))
						return { result: 'invalid_password' };
					return submit(name || (user.formvalue('account') || '').trim(), secret, description.formvalue('account') || '');
				}, showFieldError, 'cbi-modal', 'dante-account-form');
			};
			const showAccounts = () => {
				const missing = accounts?.missing || [];
				const canManage = !m.readonly && !missing.length;
				const rows = (accounts?.managed || []).map(account => E('div', {
					'class': 'tr'
				}, [E('div', { 'class': 'td' }, account.username),
					E('div', { 'class': 'td', 'style': 'overflow-wrap:anywhere' },
						document.createTextNode(account.description || '—')),
					E('div', { 'class': 'td' }, availableAccounts().includes(account.username) ? _('Available') : _('Unavailable')),
					E('div', { 'class': 'td cbi-section-actions' }, m.readonly ? [] : [E('button', {
						'class': 'btn cbi-button cbi-button-action', 'type': 'button',
						'click': ui.createHandlerFn(this, () => accountDialog(account))
					}, _('Edit')), ...(canManage ? [' ', E('button', {
						'class': 'btn cbi-button cbi-button-negative', 'type': 'button',
						'click': () => dialog(_('Delete account'), [
							E('style', {}, '.modal.dante-account-delete { width: 28rem; min-width: 0; max-width: calc(100% - 2rem); }'),
							E('p', {}, _('Delete account “%s”?').format(account.username))
						],
							_('Delete'), () => uci.sections('dante', 'socks').some(instance => instance.auth === 'username' &&
								L.toArray(instance.auth_user).includes(account.username)) ? { result: 'in_use' } : removeAccount(account.username),
							null, 'dante-account-delete')
					}, _('Delete'))] : [])]) ]));
				const packageLink = L.url('admin', 'system', 'package-manager') + '?query=' +
					encodeURIComponent(missing.length === 1 ? missing[0] : 'shadow-');
				dom.content(node, accounts ? [
					E('p', {}, _('These accounts are for SOCKS authentication only. Use them over trusted networks. Account changes take effect immediately.')),
					...(missing.length ? [E('div', { 'class': 'alert-message warning', 'role': 'status' }, [
						E('p', {}, _('Account management requires these packages: %s').format(missing.join(', '))),
						E('a', { 'class': 'btn cbi-button', href: packageLink, target: '_blank', rel: 'noopener' }, _('Open Software')),
						' ', E('button', { 'class': 'btn cbi-button', 'type': 'button',
							'click': ui.createHandlerFn(this, refreshAccounts) }, _('Refresh'))
					])] : []),
					rows.length ? E('div', { 'class': 'table' }, [
						E('div', { 'class': 'tr table-titles' }, [
							E('div', { 'class': 'th' }, _('Username')), E('div', { 'class': 'th' }, _('Description')),
							E('div', { 'class': 'th' }, _('Status')), E('div', { 'class': 'th' })
						]), ...rows
					]) : E('p', {}, _('No Dante accounts.')),
					...(canManage ? [E('button', {
						'class': 'btn cbi-button cbi-button-add', 'type': 'button',
						'click': ui.createHandlerFn(this, () => accountDialog())
					}, _('Create account'))] : [])
				] : E('p', {}, _('Unable to load Dante accounts.')));
			};
			showAccounts();
			return node;
		};

		o = s.taboption('logs', form.DummyValue, '_log');
		o.renderWidget = () => E('pre', {
			'data-dante-log': '', 'style': 'max-height:28rem;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere'
		});
		const refreshLog = () => {
			const log = m.root.querySelector('[data-dante-log]');
			if (log?.closest('[data-tab="logs"][data-tab-active="true"]'))
				return readLog(log);
		};

		s = m.section(form.GridSection, 'socks', _('Instances'));
		s.anonymous = true;
		s.addremove = true;
		s.tab('general', _('General'));
		s.tab('advanced', _('Advanced settings'));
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
			const [name, , today] = headers.querySelectorAll('.cbi-section-table-titles > th');
			for (const [header, help] of [[name, nameHelp], [today, traffic.pairOrder]])
				header?.append(' ', E('span', {
					'class': 'cbi-tooltip-container', 'tabindex': 0,
					'data-tooltip': help, 'aria-label': help,
					'style': 'display:inline-block;width:1.2em;line-height:1.2em;text-align:center;border:1px solid;border-radius:50%;font-size:.8em'
				}, '?'));
			return headers;
		};

		o = s.option(form.DummyValue, '_state', _('Status'));
		o.modalonly = false;
		o.textvalue = id => {
			const button = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral' });
			const node = E('span', { 'data-dante-state': id, 'style': 'display:inline-flex;align-items:center;gap:.5em;flex-wrap:wrap' }, [E('strong'), button]);
			button.addEventListener('click', async () => {
				if (serviceBusy || busy.has(id))
					return;
				busy.add(id);
				renderStatus();
				try {
					await runAction(['set_instance', button.dataset.action, id],
						_('Unable to change the status of instance “%s”. Check the Dante logs.')
							.format(instanceName(uci.get('dante', id))));
				}
				finally {
					busy.delete(id);
					await refreshState();
				}
			});
			updateState(node, id, service, networkStates.get(id), m.readonly, serviceBusy || busy.has(id));
			return node;
		};

		o = s.option(form.DummyValue, '_traffic_today', _('Today’s traffic'));
		o.modalonly = false;
		o.textvalue = id => trafficView.cell(id, instanceName(uci.get('dante', id)));

		o = s.taboption('general', form.RichListValue, 'bind', _('Listen address'));
		o.default = 'any';
		o.value('any', _('Any address'));
		o.rmempty = false;
		o.textvalue = id => {
			const address = uci.get('dante', id, 'bind') || 'any';
			return address === 'any' ? '0.0.0.0 / ::' : address;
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
			return value.startsWith('@') ? _('Interface: %s').format(value.slice(1)) : value;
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

		authOptions(s);
		ruleAddress(s, 'client_from', _('Client pass — from'),
			_('Use an IP address, a CIDR, or 0/0 to match both IPv4 and IPv6.'));
		ruleAddress(s, 'client_to', _('Client pass — to'));
		ruleAddress(s, 'socks_from', _('SOCKS pass — from'));
		ruleAddress(s, 'socks_to', _('SOCKS pass — to'));

		s.addModalOptions = function(section, id) {
			if (section.map.parent.addedSection === id)
				section.children.find(option => option.option === 'auth').cfgvalue = () => 'none';
			const field = section.children.find(option => option.option === 'bind');
			const saved = uci.get('dante', id, 'bind');
			if (saved && !field.keylist.includes(saved)) {
				field.keylist = field.keylist.slice();
				field.vallist = field.vallist.slice();
				field.value(saved, saved);
			}
			const users = section.children.find(option => option.option === 'auth_user');
			users.keylist = [];
			users.vallist = [];
			for (const name of availableAccounts())
				users.value(name, name);
			for (const name of L.toArray(uci.get('dante', id, 'auth_user'))) {
				if (!availableAccounts().includes(name))
					users.value(name, _('%s (unavailable)').format(name));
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
			const showError = message => content.prepend(E('p', {
				'class': 'alert-message warning', 'role': 'alert', 'data-dante-conflict': ''
			}, message));

			if (value('auth') === 'username') {
				const selected = L.toArray(value('auth_user'));
				if (!selected.length || selected.some(name => !availableAccounts().includes(name))) {
					showError(_('Select at least one available Dante account.'));
					return Promise.resolve();
				}
			}

			if (value('enabled') === '1' && port > 0) {
				const conflict = uci.sections('dante', 'socks').find(instance =>
					instance['.name'] !== id && instance.enabled !== '0' &&
					Number(instance.port || 1080) === port &&
					bindsConflict(bind, normalizeBind(instance.bind)));
				if (conflict) {
					showError(_('The listening address and port overlap with instance “%s”.').format(instanceName(conflict)));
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
			poll.add(refreshState, 5);
			poll.add(refreshLog, 5);
			poll.add(trafficView.refresh, 60);
			poll.add(() => {
				if (node.querySelector('[data-tab="traffic"][data-tab-active="true"]'))
					return trafficView.refresh(true);
			}, 5);
			node.addEventListener('cbi-tab-active', event => {
				if (event.detail?.tab === 'logs')
					refreshLog();
				else if (event.detail?.tab === 'traffic')
					trafficView.checkSelectedMode();
			}, true);
			return node;
		});
	}
});
