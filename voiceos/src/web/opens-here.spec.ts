import { describe, expect, it } from 'bun:test';
import { opensHere } from './opens-here.js';

const HERE = { hostname: 'localhost', pathname: '/chat/workstreams' };
const LOCAL = 'http://localhost:4200';

describe('opensHere', () => {
	it.each([
		['this computer, its own server', LOCAL, false, HERE, true],
		['another machine’s localhost', LOCAL, true, HERE, false],
		['a phone’s link', LOCAL, false, { hostname: 'localhost', pathname: '/phone/key' }, false],
		['over Tailscale', LOCAL, false, { ...HERE, hostname: 'mac.tail1.ts.net' }, false],
		['a proxy address, from anywhere', 'http://web.192.168.1.20.nip.io', true, HERE, true],
	])('%s', (_, url, isRemote, page, opens) => {
		expect(opensHere({ url, isRemote, page })).toBe(opens);
	});
});
