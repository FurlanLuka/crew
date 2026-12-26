import { afterEach, describe, expect, it } from 'bun:test';
import type { ClientMessage } from '../shared/protocol.js';
import { clientLog, setClientLogSink } from './client-log.js';

afterEach(() => setClientLogSink(null));

describe('clientLog', () => {
	it('goes over the connection once it is there', () => {
		const sent: ClientMessage[] = [];
		setClientLogSink((message) => sent.push(message));

		clientLog('info', 'mic', 'press ignored', { reason: 'text only' });

		expect(sent).toEqual([
			{
				type: 'client_log',
				level: 'info',
				cat: 'mic',
				msg: 'press ignored',
				fields: { reason: 'text only' },
			},
		]);
	});

	it('is dropped with no connection, never thrown', () => {
		expect(() => clientLog('warn', 'mic', 'mic denied')).not.toThrow();
	});
});
