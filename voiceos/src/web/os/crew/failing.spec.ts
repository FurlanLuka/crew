import { describe, expect, it } from 'bun:test';
import type { ApiDevServer } from '../../../api/schema.js';
import type { WorkstreamState } from '../../crew/workstreams.js';
import { markFailing } from './failing.js';

const RUNNING: WorkstreamState = { kind: 'running', text: 'Running' };

const server = (name: string, state: ApiDevServer['state']): ApiDevServer => ({
	name,
	state,
	port: 3000,
	url: 'http://localhost:3000',
	detail: null,
});

const stateOf = (servers: ApiDevServer[], state = RUNNING, ref = 'store-front/main') =>
	markFailing(
		[{ head: 'store-front', rows: [{ id: 'store-front/main', title: '', sub: '', state }] }],
		[{ ref, servers }],
	)[0]?.rows[0]?.state;

describe('markFailing', () => {
	it('a server died since it was started → the row says so', () =>
		expect(stateOf([server('web', 'died'), server('api', 'running')])).toEqual({
			kind: 'failed',
			text: 'web died',
		}));

	it('several → counted', () =>
		expect(stateOf([server('web', 'died'), server('api', 'not listening')])?.text).toBe(
			'2 servers failing',
		));

	it('all up, or still starting → as crew lists it', () =>
		expect(stateOf([server('web', 'running'), server('api', 'starting')])).toEqual(RUNNING));

	it('the same name on another machine → not this one', () =>
		expect(stateOf([server('web', 'died')], RUNNING, 'vm1:store-front/main')).toEqual(RUNNING));

	it('stopped since that check → stopped', () => {
		const stopped: WorkstreamState = { kind: 'stopped', text: 'Stopped' };

		expect(stateOf([server('web', 'died')], stopped)).toEqual(stopped);
	});
});
