import { describe, expect, it } from 'bun:test';
import { onBlockedPage, openPage, type PageLink } from './open-page.js';

const URL_HERE = 'http://localhost:4200';

const run = (overrides: Partial<Parameters<typeof openPage>[0]> = {}, isAllowed = true) => {
	const opened: string[] = [];
	const blocked: PageLink[] = [];
	const stop = onBlockedPage((link) => blocked.push(link));
	const result = openPage({
		name: 'web',
		url: URL_HERE,
		workstream: 'store-front/main',
		pathname: '/chat',
		open: (url) => {
			opened.push(url);

			return isAllowed;
		},
		...overrides,
	});

	stop();

	return { result, opened, blocked };
};

describe('openPage', () => {
	it('a page here → opened in a new tab, and said', () => {
		const { result, opened, blocked } = run();

		expect(result).toEqual({ status: 'done', speech: 'Opened web in a new tab.' });
		expect(opened).toEqual([URL_HERE]);
		expect(blocked).toEqual([]);
	});

	it('the browser blocks the tab → its link is handed over, and said', () => {
		const { result, blocked } = run({}, false);

		expect(result.status === 'done' && result.speech).toContain('Tap Open');
		expect(blocked).toEqual([{ name: 'web', url: URL_HERE }]);
	});

	it.each([
		['another machine', { workstream: 'vm1:store-front/main' }, 'vm1'],
		['a phone', { pathname: '/phone/key' }, 'the computer it runs on'],
	])('a localhost address from %s → said, never opened', (_name, from, where) => {
		const { result, opened } = run(from);

		expect(result).toMatchObject({ status: 'conflict', speech: expect.stringContaining(where) });
		expect(opened).toEqual([]);
	});

	it('an address that works from anywhere → opened from a phone too', () =>
		expect(run({ url: 'https://web.example.test', pathname: '/phone/key' }).opened).toHaveLength(
			1,
		));
});
