// Recorded cases of the workspace's rules (testdata/os/rules): the outputs of the server the Voice OS
// tab used before it moved into crew, so a port that drifts shows as a failing line.
import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// biome-ignore lint/suspicious/noExplicitAny: a recorded input is whatever its rule takes
export type GoldenInput = any;
export type GoldenRules = Record<string, (input: GoldenInput) => unknown>;

interface GoldenCase {
	fn: string;
	input: GoldenInput;
	json: string;
}

export const OS_TESTDATA = join(import.meta.dir, '../../testdata/os');

export const readGoldenCases = (file: string): GoldenCase[] =>
	readFileSync(join(OS_TESTDATA, 'rules', file), 'utf8')
		.split('\n')
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line));

// A rule crew left out is named in `leftOut`: an unknown one fails, so nothing is skipped silently.
export const expectGolden = (
	file: string,
	// How many cases the file holds: a recording cut short fails instead of passing with less.
	count: number,
	rules: GoldenRules,
	leftOut: readonly string[] = [],
): void => {
	const cases = readGoldenCases(file);
	const mismatches: string[] = [];

	expect(cases).toHaveLength(count);

	for (const [at, { fn, input, json }] of cases.entries()) {
		if (leftOut.includes(fn)) {
			continue;
		}

		const rule = rules[fn];
		const actual = rule ? JSON.stringify(rule(input) ?? null) : `no rule named ${fn}`;

		if (actual !== json) {
			mismatches.push(`${file}:${at + 1} ${fn}\n  recorded: ${json}\n  ours:     ${actual}`);
		}
	}

	expect(mismatches.slice(0, 5)).toEqual([]);
};
