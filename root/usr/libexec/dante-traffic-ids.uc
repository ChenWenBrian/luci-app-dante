'use strict';

import { cursor } from 'uci';
import { new_id, valid_id } from 'dante_traffic_common';

const config = cursor();
const existing = {};
const missing = [];

if (!config.load('dante'))
	exit(1);

config.foreach('dante', 'socks', (section) => {
	const id = section.traffic_id;
	if (!id)
		push(missing, section['.name']);
	else if (valid_id(id))
		existing[id] = true;
});

for (let name in missing) {
	let id = new_id();
	while (id && existing[id])
		id = new_id();
	if (!id || !config.set('dante', name, 'traffic_id', id))
		exit(1);
	existing[id] = true;
}

if (length(missing) && !config.commit('dante'))
	exit(1);
