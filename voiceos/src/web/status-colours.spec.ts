// Red is only a failure: a task handed over and a task that needs you never take the failure colour,
// and the classes they do take never read --crit in the stylesheets.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Tone, toneOfTask } from './os/look.js';
import { task as apiTask } from './os/spec-fixtures.js';

const css = ['styles.css', 'os.css', 'session.css', 'crew.css']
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

describe('a task tone is never the failure colour', () => {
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
