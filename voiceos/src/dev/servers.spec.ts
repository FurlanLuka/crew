import { describe, expect, it } from 'bun:test';
import type { DevServer } from '../shared/protocol.js';
import {
	buildFallbackFixPrompt,
	parseCheckRows,
	parseRouteRows,
	toServerState,
	toServers,
	type CheckRow,
} from './servers.js';

const CHECK_JSON = JSON.stringify([
	{
		project: 'signals-api',
		server: 'signals-api',
		port: 51049,
		alive: true,
		listening: true,
		referenced: true,
		took_ms: 14,
	},
	{
		project: 'signals-app',
		server: 'signals-app',
		port: 51050,
		alive: true,
		listening: true,
		referenced: false,
		took_ms: 33,
	},
	{
		project: 'worker',
		server: 'worker',
		port: 0,
		alive: true,
		listening: false,
		referenced: false,
		took_ms: 2,
	},
]);
const ROUTES_JSON = JSON.stringify([
	{
		worktree: 'signals/wrk1',
		server_name: 'signals-api',
		external_port: 3000,
		url: 'http://localhost:51049',
	},
	{
		worktree: 'signals/main',
		server_name: 'signals-api',
		external_port: 3000,
		url: 'http://localhost:63470',
	},
]);

const createRow = (patch: Partial<CheckRow>): CheckRow => ({
	project: 'p',
	server: 's',
	port: 1,
	alive: true,
	listening: true,
	referenced: true,
	...patch,
});
const createServer = (name: string, state: DevServer['state']): DevServer => ({
	name,
	port: 1,
	url: null,
	state,
	detail: null,
});

describe('parsing crew output', () => {
	it('check and status JSON → rows; the URL joined by worktree and server name', () => {
		const servers = toServers({
			ref: 'signals/wrk1',
			rows: parseCheckRows(CHECK_JSON),
			routes: parseRouteRows(ROUTES_JSON),
		});
		expect(servers).toEqual([
			{
				name: 'signals-api',
				port: 51049,
				url: 'http://localhost:51049',
				state: 'running',
				detail: null,
			},
			{ name: 'signals-app', port: 51050, url: null, state: 'running', detail: null },
			{ name: 'worker', port: 0, url: null, state: 'running', detail: null },
		]);
	});

	it('malformed output → an error, not a crash later', () => {
		expect(() => parseCheckRows('not json')).toThrow();
		expect(() => parseCheckRows('{"a":1}')).toThrow('expected a JSON array');
		expect(parseCheckRows('[{"nope":true}]')).toEqual([]);
	});
});

describe('toServerState', () => {
	it('exited → died; running without listening → failing only when something points at it', () => {
		expect(toServerState(createRow({ alive: false }))).toBe('died');
		expect(toServerState(createRow({ listening: false, referenced: true }))).toBe('not listening');
		expect(toServerState(createRow({ listening: false, referenced: false }))).toBe('running');
		expect(toServerState(createRow({}))).toBe('running');
	});
});

describe('buildFallbackFixPrompt', () => {
	it('names the failing servers and the crew commands to fix them with', () => {
		const prompt = buildFallbackFixPrompt({
			ref: 'signals/wrk1',
			servers: [
				{ ...createServer('api', 'died'), port: 51049, detail: 'exit 1' },
				createServer('web', 'running'),
			],
		});
		expect(prompt).toContain('- api (port 51049): died — exit 1');
		expect(prompt).not.toContain('web');
		expect(prompt).toContain('crew dev logs signals/wrk1 <server>');
	});
});
