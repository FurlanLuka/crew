import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import type { Input } from '../shared/protocol.js';
import { Store } from '../state/store.js';
import { worktree } from '../../test/support/reduce.js';
import { loadColors, persistColors } from './colors.js';

configureLog({ quiet: true });

type Machine = Extract<Input, { type: 'machines' }>['machines'][number];

const REF = 'store-front/main';

const createFile = (content?: string): string => {
	const file = join(mkdtempSync(join(tmpdir(), 'voiceos-colors-')), 'colors.json');

	if (content !== undefined) {
		writeFileSync(file, content);
	}

	return file;
};

// Booted as app.ts does: the machines are in the state before the colors load.
const bootStore = (machines: Machine[] = []): Store => {
	const store = new Store();

	store.dispatch({ type: 'machines', machines });
	store.dispatch({ type: 'worktrees', worktrees: [worktree(REF), worktree('signals/main')] });

	return store;
};

describe('loadColors', () => {
	it('missing, corrupt, a list, or what is no color → what can be read, or nothing', () => {
		expect(loadColors(join(tmpdir(), 'voiceos-no-such-colors.json'))).toEqual({});
		expect(loadColors(createFile('{not json'))).toEqual({});
		expect(loadColors(createFile('["#a98bff"]'))).toEqual({});
		expect(loadColors(createFile('{"a/main": "#A98BFF", "b/main": "red;x", "c/main": 3}'))).toEqual(
			{ 'a/main': '#a98bff' },
		);
	});
});

describe('persistColors', () => {
	it('given and cleared → written each time, and read back by the next boot', () => {
		const file = createFile();
		const store = bootStore();

		persistColors({ store, file });
		expect(existsSync(file)).toBe(false);

		store.dispatch({ type: 'set_color', ref: REF, color: '#a98bff' });

		const next = bootStore();

		persistColors({ store: next, file });
		expect(next.state.colors).toEqual({ [REF]: '#a98bff' });

		next.dispatch({ type: 'set_color', ref: REF, color: null });
		expect(loadColors(file)).toEqual({});
	});

	it('one of another machine → kept while it is listed, gone from the file with it', () => {
		const file = createFile('{"vm1:signals/wrk1": "#3fc6c6"}');
		const store = bootStore([{ id: 'vm1', host: 'dev@studio-mini', name: 'studio-mini' }]);

		persistColors({ store, file });
		expect(store.state.colors).toEqual({ 'vm1:signals/wrk1': '#3fc6c6' });
		store.dispatch({ type: 'set_color', ref: REF, color: '#a98bff' });
		expect(loadColors(file)).toEqual({ 'vm1:signals/wrk1': '#3fc6c6', [REF]: '#a98bff' });

		store.dispatch({ type: 'machines', machines: [] });
		expect(loadColors(file)).toEqual({ [REF]: '#a98bff' });
	});

	it('one given before the file was read → both kept', () => {
		const file = createFile('{"store-front/main": "#a98bff"}');
		const store = bootStore();

		store.dispatch({ type: 'set_color', ref: 'signals/main', color: '#3fc6c6' });
		persistColors({ store, file });

		expect(loadColors(file)).toEqual({ [REF]: '#a98bff', 'signals/main': '#3fc6c6' });
	});
});
