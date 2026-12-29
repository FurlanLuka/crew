import { describe, expect, it } from 'bun:test';
import { type BrowserFacts, describeObstacle, keyOf, stateOf } from './notification-state.js';

const IPHONE: BrowserFacts = {
	platform: 'ios',
	isStandalone: true,
	isSecure: true,
	hasPush: true,
	permission: 'default',
};
const ANDROID: BrowserFacts = { ...IPHONE, platform: 'other' };

describe('stateOf', () => {
	it.each<[string, BrowserFacts, boolean, string]>([
		[
			'plain HTTP, whatever else',
			{ ...IPHONE, isSecure: false, hasPush: false },
			false,
			'insecure',
		],
		[
			'an iPhone in Safari',
			{ ...IPHONE, isStandalone: false, hasPush: false },
			false,
			'needs_install',
		],
		['Android in its browser', { ...ANDROID, isStandalone: false }, false, 'off'],
		['an old iPhone, installed', { ...IPHONE, hasPush: false }, false, 'unsupported'],
		['denied', { ...IPHONE, permission: 'denied' }, true, 'blocked'],
		['never asked', IPHONE, false, 'off'],
		['allowed, not subscribed', { ...IPHONE, permission: 'granted' }, false, 'off'],
		['allowed and subscribed', { ...IPHONE, permission: 'granted' }, true, 'on'],
		['crew thinks so, the permission was reset', IPHONE, true, 'off'],
	])('%s → %s', (_name, facts, isSubscribed, state) =>
		expect(stateOf(facts, isSubscribed)).toBe(state as never),
	);
});

describe('describeObstacle', () => {
	it('blocked → where to allow it, by phone', () => {
		expect(describeObstacle('blocked', IPHONE)).toContain('Settings → Notifications → crew');
		expect(describeObstacle('blocked', ANDROID)).toContain('App info → Notifications');
	});

	it('on or off → nothing in the way', () => {
		expect(describeObstacle('on', IPHONE)).toBeNull();
		expect(describeObstacle('off', ANDROID)).toBeNull();
	});
});

it('keyOf → base64url as crew writes its key, unpadded', () => {
	const key = Uint8Array.from([4, 255, 254, 251, 62]);

	expect(keyOf(key.buffer)).toBe(Buffer.from(key).toString('base64url'));
	expect(keyOf(null)).toBeNull();
});
