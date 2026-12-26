import { describe, expect, it } from 'bun:test';
import type { ApiOsConfig } from '../../api/schema.js';
import { nextConfigState, readConfigFailure, toConfigState } from './use-os-config.js';

const config = (missing: ApiOsConfig['missing']): ApiOsConfig => ({
	missing,
	isPhone: false,
	isOnboarded: true,
	isSettingUp: false,
	version: 'a',
});

describe('toConfigState', () => {
	it('keys missing → ready all the same: voice is optional', () =>
		expect(toConfigState(config(['jev']))).toEqual({ status: 'ready', config: config(['jev']) }));
});

describe('nextConfigState', () => {
	const ready = toConfigState(config(['jev']));

	it('a key saved → the newer read', () =>
		expect(nextConfigState(ready, toConfigState(config([])))).toEqual(toConfigState(config([]))));
	it('the same answer → the same object, so nothing draws again', () =>
		expect(nextConfigState(ready, toConfigState(config(['jev'])))).toBe(ready));
	it('a later read that failed → stays open', () =>
		expect(nextConfigState(ready, { status: 'error', message: 'x' })).toBe(ready));
	it('not open yet → whatever was read', () =>
		expect(nextConfigState({ status: 'loading' }, { status: 'error', message: 'x' })).toEqual({
			status: 'error',
			message: 'x',
		}));
});

describe('readConfigFailure', () => {
	it("no code → crew's server is out of reach, said with how to start it", () =>
		expect(readConfigFailure(new TypeError('Failed to fetch'))).toEqual({
			status: 'error',
			message: "Can't reach crew's server. Run crew in a terminal.",
		}));
	it('another refusal → its own words', () =>
		expect(
			readConfigFailure(
				Object.assign(new Error('the server answered something else'), { code: 'INVALID_REPLY' }),
			),
		).toEqual({ status: 'error', message: 'the server answered something else' }));
});
