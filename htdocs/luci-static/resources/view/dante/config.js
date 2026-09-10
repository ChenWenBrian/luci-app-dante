'use strict';
'require view';
'require form';
'require tools.widgets as widgets';

return view.extend({
	render: function() {
		var m, s, o;

		m = new form.Map('dante', _('Dante SOCKS'),
			_('Configure dedicated IPv4 and IPv6 Dante SOCKS5 instances.'));

		s = m.section(form.NamedSection, 'global', 'global', _('Global settings'));
		s.addremove = false;
		s.anonymous = true;

		o = s.option(form.Flag, 'enabled', _('Enable Dante'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('Warning: the generated configuration does not require authentication. Restrict access with the OpenWrt firewall and never expose the listening ports to untrusted networks.');

		s = m.section(form.NamedSection, 'ipv4', 'socks', _('IPv4 SOCKS'));
		s.addremove = false;
		s.anonymous = true;

		o = s.option(form.Flag, 'enabled', _('Enable IPv4 SOCKS'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'bind', _('Listen address'));
		o.default = '0.0.0.0';
		o.placeholder = '0.0.0.0';
		o.datatype = 'ipaddr';
		o.rmempty = false;
		o.description = _('Address used by clients to connect to this proxy instance.');

		o = s.option(form.Value, 'port', _('Listen port'));
		o.default = '5104';
		o.placeholder = '5104';
		o.datatype = 'port';
		o.rmempty = false;

		o = s.option(widgets.DeviceSelect, 'external', _('External device'));
		o.default = 'wan';
		o.placeholder = 'wan';
		o.nocreate = false;
		o.rmempty = false;
		o.description = _('Linux network device used for outgoing connections, for example wan, eth1.58 or pppoe-wan.');

		s = m.section(form.NamedSection, 'ipv6', 'socks', _('IPv6 SOCKS'));
		s.addremove = false;
		s.anonymous = true;

		o = s.option(form.Flag, 'enabled', _('Enable IPv6 SOCKS'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'bind', _('Listen address'));
		o.default = '0.0.0.0';
		o.placeholder = '0.0.0.0';
		o.datatype = 'ipaddr';
		o.rmempty = false;
		o.description = _('Address used by clients to connect to this proxy instance.');

		o = s.option(form.Value, 'port', _('Listen port'));
		o.default = '5106';
		o.placeholder = '5106';
		o.datatype = 'port';
		o.rmempty = false;

		o = s.option(widgets.DeviceSelect, 'external', _('External device'));
		o.default = 'wan.58';
		o.placeholder = 'wan.58';
		o.nocreate = false;
		o.rmempty = false;
		o.description = _('Linux network device used for outgoing connections, for example wan.58, eth1.58 or pppoe-wan.');

		return m.render();
	}
});
