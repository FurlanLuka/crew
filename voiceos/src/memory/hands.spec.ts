import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import { Store } from '../state/store.js';
import { persistHands } from './hands.js';

configureLog({ quiet: true });

const newFile = (): string => join(mkdtempSync(join(tmpdir(), 'voiceos-hands-')), 'hands.json');

describe('persistHands', () => {
	it('no file yet → loaded as fresh, and what the state then holds is written', () => {
		const file = newFile();
		const store = new Store();

		persistHands({ store, file });

		expect(store.state.handsDelivered).toEqual({});
		expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({});
	});

	it('a saved file → loaded as it was, not fresh', () => {
		const file = newFile();
		const store = new Store();

		writeFileSync(file, JSON.stringify({ 'store-front/main#3': '2026-10-02T10:00:00Z' }));
		persistHands({ store, file });

		expect(existsSync(file)).toBe(true);
		expect(store.state.handsDelivered).toEqual({ 'store-front/main#3': '2026-10-02T10:00:00Z' });
	});
});
