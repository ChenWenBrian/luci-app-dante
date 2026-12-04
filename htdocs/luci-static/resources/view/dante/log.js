'use strict';
'require view';
'require fs';
'require poll';

function readLog(node) {
	return fs.exec_direct('/bin/sh', ['/usr/libexec/dante-log.sh']).then(log => {
		node.textContent = log.trim() || _('No Dante log entries.');
	}).catch(error => {
		node.textContent = _('Unable to read Dante logs: %s').format(error.message);
	});
}

return view.extend({
	render: function() {
		const log = E('pre', { 'style': 'white-space:pre-wrap; overflow-wrap:anywhere' });
		poll.add(() => readLog(log), 5);
		return readLog(log).then(() => E([], [E('h2', {}, _('Logs')), log]));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
