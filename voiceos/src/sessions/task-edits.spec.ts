import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	describeEditRefusal,
	isInside,
	readWriteTarget,
	refuseEdit,
	resolveReal,
} from './task-edits.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'task-edits-')));
const copy = join(root, 'scratch', 'a1b2c3');
const main = join(root, 'main', 'store-api');
const plans = join(root, 'claude', 'plans');

mkdirSync(join(copy, 'store-api', 'src'), { recursive: true });
mkdirSync(join(main, 'src'), { recursive: true });
mkdirSync(plans, { recursive: true });
// A link inside the copy that points at the main checkout.
symlinkSync(main, join(copy, 'to-main'));

const GUARD = { folder: copy, allowed: [copy, plans] };

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('refuseEdit', () => {
	it.each([
		['Edit', { file_path: join(copy, 'store-api', 'src', 'cart.ts') }],
		['Write', { file_path: join(copy, 'store-api', 'src', 'new', 'deep', 'file.ts') }],
		['MultiEdit', { file_path: join(copy, 'README.md') }],
		['NotebookEdit', { notebook_path: join(copy, 'nb.ipynb') }],
		['Write', { file_path: 'store-api/src/relative.ts' }],
		['Write', { file_path: join(plans, 'the-plan.md') }],
	])('%s inside its folder → allowed', (tool, input) => {
		expect(refuseEdit(GUARD, tool, input)).toBeNull();
	});

	it.each([
		['Edit', join(main, 'src', 'cart.ts')],
		['Write', join(main, 'src', 'not-yet.ts')],
		['Write', join(copy, '..', '..', 'main', 'store-api', 'a.ts')],
		['Edit', join(copy, 'to-main', 'src', 'cart.ts')],
		['Write', join(copy, 'to-main', 'missing', 'dir', 'a.ts')],
		['Write', '../../main/store-api/a.ts'],
		['Write', '/etc/hosts'],
	])('%s at %s → refused, naming the task folder', (tool, path) => {
		expect(refuseEdit(GUARD, tool, { file_path: path })).toBe(describeEditRefusal(copy, path));
	});

	it('NotebookEdit outside → refused', () => {
		expect(refuseEdit(GUARD, 'NotebookEdit', { notebook_path: join(main, 'a.ipynb') })).toContain(
			copy,
		);
	});

	it('a folder that only shares a prefix with the task’s → outside', () => {
		expect(refuseEdit(GUARD, 'Write', { file_path: `${copy}-old/a.ts` })).not.toBeNull();
	});

	it('other tools, or no path → not its to judge', () => {
		expect(refuseEdit(GUARD, 'Read', { file_path: join(main, 'a.ts') })).toBeNull();
		expect(refuseEdit(GUARD, 'Bash', { command: 'ls' })).toBeNull();
		expect(refuseEdit(GUARD, 'Write', {})).toBeNull();
	});
});

describe('the pieces', () => {
	it('readWriteTarget → the path each write tool names', () => {
		expect(readWriteTarget('Edit', { file_path: '/a' })).toBe('/a');
		expect(readWriteTarget('NotebookEdit', { notebook_path: '/b' })).toBe('/b');
		expect(readWriteTarget('Grep', { path: '/c' })).toBeNull();
	});

	it('isInside → the folder itself or under it, never a sibling with its prefix', () => {
		expect(isInside('/a/b', '/a/b')).toBe(true);
		expect(isInside('/a/b/c', '/a/b')).toBe(true);
		expect(isInside('/a/bc', '/a/b')).toBe(false);
	});

	it('resolveReal → a link followed even below a missing part', () => {
		expect(resolveReal(join(copy, 'to-main', 'x', 'y.ts'))).toBe(join(main, 'x', 'y.ts'));
	});
});
