import { describe, expect, it } from 'bun:test';
import { nameFromPath, nameFromUrl, planRepo } from './repo-names.js';

describe('the name a new project gets when none is typed', () => {
	it.each([
		['https://github.com/acme/store-api', 'store-api'],
		['https://github.com/acme/store-api.git/', 'store-api'],
		['git@github.com:acme/store-front.git', 'store-front'],
		['  ', ''],
	])('url %p → %p', (url, name) => {
		expect(nameFromUrl(url)).toBe(name);
	});

	it.each([
		['/Users/dev/code/signals', 'signals'],
		['~/code/admin/', 'admin'],
	])('path %p → %p', (path, name) => {
		expect(nameFromPath(path)).toBe(name);
	});
});

describe('planRepo', () => {
	const URL = 'git@github.com:acme/signals.git';

	it('a Git link → cloned, under its own name', () =>
		expect(planRepo({ source: ` ${URL} `, name: null })).toEqual({
			name: 'signals',
			command: { type: 'add_project', name: 'signals', url: URL },
		}));

	it.each(['~/code/admin', '/srv/code/admin', './admin'])(
		'a folder, %p → used where it is',
		(source) =>
			expect(planRepo({ source, name: null }).command).toEqual({
				type: 'add_project',
				name: 'admin',
				path: source,
			}),
	);

	it('a typed name → used', () =>
		expect(planRepo({ source: URL, name: 'infra-ops' }).name).toBe('infra-ops'));

	it('nothing to add, or its name cleared → no command yet', () => {
		expect(planRepo({ source: '', name: 'signals' }).command).toBeNull();
		expect(planRepo({ source: URL, name: ' ' }).command).toBeNull();
	});
});
