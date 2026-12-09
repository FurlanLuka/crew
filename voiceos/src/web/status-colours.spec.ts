// Red is only a failure: a task handed over and a task that needs you never take the failure colour,
// in Chat (its dot classes) or in the Voice OS tab (its tones), and the classes they do take never
// read --crit in the stylesheets.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskInfo } from '../shared/tasks.js';
import { type Tone, toneOfTask } from './os/look.js';
import { task as apiTask } from './os/spec-fixtures.js';
import { isTaskNeedingYou, taskDotOf } from './workstream.js';

const css = ['styles.css', 'os.css', 'voice.css', 'workstream.css']
	.map((file) => readFileSync(join(import.meta.dir, file), 'utf8'))
	.join('\n');

// Every declaration block whose selector list names the selector exactly.
const rulesFor = (selector: string): string[] =>
	[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
		.filter(([, selectors]) =>
			(selectors ?? '')
				.split(',')
				.map((each) => each.replace(/\/\*[\s\S]*?\*\//g, '').trim())
				.includes(selector),
		)
		.map(([, , body]) => body ?? '');

const usesCrit = (selector: string): boolean =>
	rulesFor(selector).some((body) => body.includes('--crit'));

const HANDED = '2026-12-01T10:08:00Z';

const chatTask = (overrides: Partial<TaskInfo>): TaskInfo => ({
	n: 1,
	id: 'ab1c1',
	title: 'Cart totals',
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-12-01T09:00:00Z',
	updated: '2026-12-01T10:00:00Z',
	...overrides,
});

const FAILURE_DOTS = ['ask', 'fail'];

describe('Chat: a task dot is never the failure colour', () => {
	it.each([
		['needs you', { status: 'needs_you' as const }, 'needs'],
		['handed, done', { status: 'done' as const, handed: HANDED }, 'handed'],
		['handed, needs you', { status: 'needs_you' as const, handed: HANDED }, 'handed'],
	])('%s → %s', (_name, patch, want) => {
		const dot = taskDotOf(chatTask(patch));

		expect(dot).toBe(want);
		expect(FAILURE_DOTS).not.toContain(dot);
		expect(usesCrit(`.dot.${dot}`)).toBe(false);
	});

	it('a handed task never counts as needing you', () => {
		expect(isTaskNeedingYou(chatTask({ status: 'needs_you', handed: HANDED }))).toBe(false);
		expect(isTaskNeedingYou(chatTask({ status: 'needs_you' }))).toBe(true);
	});
});

describe('Voice OS tab: a task tone is never the failure colour', () => {
	it.each([
		['needs you', { status: 'needs_you' as const }, 'needs' as Tone],
		['handed, done', { status: 'done' as const, isHanded: true }, 'off' as Tone],
		['handed, needs you', { status: 'needs_you' as const, isHanded: true }, 'off' as Tone],
	])('%s → %s', (_name, patch, want) => {
		const tone = toneOfTask(apiTask(1, patch));

		expect(tone).toBe(want);
		expect(usesCrit(`.tone-${tone}`)).toBe(false);
		expect(usesCrit(`.dot.${tone}`)).toBe(false);
	});
});

describe('the stylesheets', () => {
	it('needs you reads its own calm tokens, failures keep red', () => {
		for (const selector of ['.dot.needs', '.dot.blocked', '.tone-needs', '.btn.needs']) {
			expect(rulesFor(selector).join('')).toContain('--needs');
			expect(usesCrit(selector)).toBe(false);
		}

		for (const selector of ['.dot.ask', '.dot.fail', '.c-crit']) {
			expect(usesCrit(selector)).toBe(true);
		}
	});

	it('--needs is its own colour, not an alias of red', () => {
		const needs = /--needs:\s*([^;]+);/.exec(css)?.[1]?.trim();
		const crit = /--crit:\s*([^;]+);/.exec(css)?.[1]?.trim();

		expect(needs).toBeDefined();
		expect(needs).not.toBe(crit);
		expect(needs).not.toContain('crit');
	});
});
