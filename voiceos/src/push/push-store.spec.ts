import { afterEach, describe, expect, it } from 'bun:test';
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import { createPushStore, type Subscription } from './push-store.js';

configureLog({ quiet: true });

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const newFile = () => {
	const dir = mkdtempSync(join(tmpdir(), 'crew-push-'));

	dirs.push(dir);

	return join(dir, 'keys', 'push.json');
};

const subscription = (
	phoneId: string,
	endpoint = `https://web.push.apple.com/${phoneId}`,
): Subscription => ({
	phoneId,
	endpoint,
	p256dh: 'key',
	auth: 'auth',
	origin: 'https://mac.tail.ts.net',
	wantsFinished: false,
});

describe('createPushStore', () => {
	it('no phone yet → keys to subscribe with, and no file', () => {
		const file = newFile();
		const store = createPushStore(file);

		store.setTold(['ask:1'], {});

		expect(store.vapid.publicKey).toHaveLength(87);
		expect(existsSync(file)).toBe(false);
	});

	it('a phone → kept with the keys and what was told, readable by the owner only, after a restart too', () => {
		const file = newFile();
		const store = createPushStore(file);

		store.put(subscription('p1'));
		store.setTold(['ask:1'], { 'ask:2': { reached: ['p1'], joined: [] } });

		const again = createPushStore(file);

		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(again.vapid).toEqual(store.vapid);
		expect(again.list()).toEqual([subscription('p1')]);
		expect(again.told).toEqual(['ask:1']);
		expect(again.heard).toEqual({ 'ask:2': { reached: ['p1'], joined: [] } });
	});

	it('a looser file → tightened', () => {
		const file = newFile();

		createPushStore(file).put(subscription('p1'));
		chmodSync(file, 0o644);
		createPushStore(file);

		expect(statSync(file).mode & 0o777).toBe(0o600);
	});

	it('the same phone again → replaced; the same browser under a new code → moved', () => {
		const store = createPushStore(newFile());

		store.put(subscription('p1', 'https://web.push.apple.com/old'));
		store.put(subscription('p1', 'https://web.push.apple.com/new'));
		expect(store.list().map(({ endpoint }) => endpoint)).toEqual([
			'https://web.push.apple.com/new',
		]);

		store.put(subscription('p2', 'https://web.push.apple.com/new'));
		expect(store.list().map(({ phoneId }) => phoneId)).toEqual(['p2']);
	});

	it('removed → gone from the file', () => {
		const file = newFile();
		const store = createPushStore(file);

		store.put(subscription('p1'));
		store.put(subscription('p2'));
		store.remove('p1');

		expect(
			createPushStore(file)
				.list()
				.map(({ phoneId }) => phoneId),
		).toEqual(['p2']);
	});

	it.each([
		'{not json',
		'{"vapid":{}}',
		'{"vapid":{"publicKey":"x","privateKey":"y"},"subscriptions":[]}',
	])('a broken file (%s) → starts over, and works', (text) => {
		const file = newFile();

		createPushStore(file).put(subscription('p1'));
		writeFileSync(file, text);
		const store = createPushStore(file);

		expect(store.list()).toEqual([]);
		store.put(subscription('p1'));
		expect(JSON.parse(readFileSync(file, 'utf8')).subscriptions).toHaveLength(1);
	});
});
