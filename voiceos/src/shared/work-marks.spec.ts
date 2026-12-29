import { describe, expect, it } from 'bun:test';
import { createMarkFilter, readWorkMark, stripWorkMarks } from './work-marks.js';

const SPOKEN = '<spoken>Done.</spoken>';

const streamed = (text: string, size: number): string => {
	const filter = createMarkFilter();
	let shown = '';

	for (let at = 0; at < text.length; at += size) {
		shown += filter.push(text.slice(at, at + size));
	}

	return shown + filter.flush();
};

const CASES: [string, string, string, ReturnType<typeof readWorkMark>][] = [
	[
		'on the line after the spoken line → gone with its line',
		`${SPOKEN}\n<work is="same"/>\n\nThe rest.`,
		`${SPOKEN}\n\nThe rest.`,
		{ is: 'same' },
	],
	[
		'right after the spoken line → gone',
		`${SPOKEN}<work is="aside" />\nThe rest.`,
		`${SPOKEN}The rest.`,
		{ is: 'aside' },
	],
	[
		'first of all → gone',
		'<work is="back" entry="E12"/>\nBack to it.',
		'Back to it.',
		{ is: 'back', entry: 12 },
	],
	[
		'a title with quotes and a > in it → read whole',
		`${SPOKEN}\n<work is="new" title="Rename "Save" > "Keep""/>\n`,
		`${SPOKEN}\n`,
		{ is: 'new', title: 'Rename "Save" > "Keep"' },
	],
	[
		'the title before the kind → read',
		'<work title="Phone alerts" is="new"/>Text',
		'Text',
		{ is: 'new', title: 'Phone alerts' },
	],
	['a closing tag of its own → gone too', '<work is="same"></work>\nText', 'Text', { is: 'same' }],
	[
		'two marks → both gone, the last counts',
		'<work is="same"/>\n<work is="aside"/>\nText',
		'Text',
		{ is: 'aside' },
	],
	[
		'in a sentence → text',
		'Write <work is="same"/> after it.',
		'Write <work is="same"/> after it.',
		null,
	],
	[
		'in a code block → text',
		'```xml\n<work is="same"/>\n```\nText',
		'```xml\n<work is="same"/>\n```\nText',
		null,
	],
	['a kind nobody knows → text', '<work is="odd"/>', '<work is="odd"/>', null],
	['another tag → text', '<worker id="1"/>\n<b>x</b>', '<worker id="1"/>\n<b>x</b>', null],
	['never finished → text', '<work is="new" title="Pho', '<work is="new" title="Pho', null],
	[
		'a broken one, then a whole one → the whole one counts',
		'<work is="new\n<work is="same"/>\nText',
		'<work is="new\nText',
		{ is: 'same' },
	],
];

describe('work marks', () => {
	it.each(CASES)('%s', (_, text, shown, mark) => {
		expect(stripWorkMarks(text)).toBe(shown);
		expect(readWorkMark(text)).toEqual(mark);
	});

	it.each(CASES)('streamed, however it is cut: %s', (_, text, shown) => {
		for (const size of [1, 2, 3, 7, 1000]) {
			expect(streamed(text, size)).toBe(shown);
		}
	});

	it('text that only begins like a mark is given back after 300 characters', () => {
		const text = `<work is="new" title="${'x'.repeat(400)}`;
		const filter = createMarkFilter();

		expect(filter.push(text)).toBe(text);
	});
});
