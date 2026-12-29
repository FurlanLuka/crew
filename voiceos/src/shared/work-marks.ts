// A session marks each reply with the piece of work it belongs to, for crew's changelog:
// <work is="same"/>, <work is="aside"/>, <work is="new" title="Phone alerts"/>, <work is="back" entry="E2"/>.
// The developer never sees one: crew takes them out of everything it shows, streamed or whole. Only a
// tag at the start of a line, or right after the spoken line, counts: one quoted in a sentence or in
// code is text.

const MARK_KINDS = ['same', 'new', 'aside', 'back'] as const;

export type WorkMarkKind = (typeof MARK_KINDS)[number];

export interface WorkMark {
	is: WorkMarkKind;
	title?: string;
	// The entry's number: E2 → 2
	entry?: number;
}

export interface MarkFilter {
	push: (chunk: string) => string;
	// What was held back in case a mark was coming, once nothing more comes.
	flush: () => string;
	readonly marks: WorkMark[];
}

// Longer than any mark: text that only began like one is given back
const MAX_MARK_CHARS = 300;
const OPENING = '<work ';
const CLOSING = '</work>';
const SPOKEN_END_PATTERN = /<\/spoken(?:\s+asks)?\s*>[ \t]*$/i;
const FENCE_PATTERN = /^\s{0,3}(?:```|~~~)/;
const TITLE_PATTERN = /\stitle="(.*?)"\s*(?=(?:is|entry)=|\/?>$)/;

const isMarkKind = (value: string | undefined): value is WorkMarkKind =>
	MARK_KINDS.some((kind) => kind === value);

const parseMark = (tag: string): WorkMark | null => {
	const is = /\sis="([a-z]+)"/.exec(tag)?.[1];

	if (!isMarkKind(is)) {
		return null;
	}

	const title = TITLE_PATTERN.exec(tag)?.[1]?.trim();
	const entry = Number(/\sentry="[Ee#]?(\d{1,6})"/.exec(tag)?.[1] ?? 0);

	return { is, ...(title ? { title } : {}), ...(entry ? { entry } : {}) };
};

// A title may hold a > of its own, so an even number of quotes says the tag is over
const isWholeTag = (held: string): boolean =>
	held.endsWith('/>') || (held.endsWith('>') && held.split('"').length % 2 === 1);

const couldBeMark = (held: string): boolean =>
	OPENING.startsWith(held) || held.startsWith(OPENING) || CLOSING.startsWith(held);

/** One reading of marks for a stream and for whole text: what is shown is the same either way. */
export const createMarkFilter = (): MarkFilter => {
	const marks: WorkMark[] = [];
	// The line as written so far, marks left out: where a mark may start and where a fence opens.
	let line = '';
	let held = '';
	let isInFence = false;
	let isAfterMark = false;

	const write = (char: string): string => {
		if (char === '\n') {
			isInFence = FENCE_PATTERN.test(line) ? !isInFence : isInFence;
			line = '';
		} else {
			line += char;
		}

		return char;
	};

	const canStart = (): boolean =>
		!isInFence && (line.trim() === '' || SPOKEN_END_PATTERN.test(line));

	const giveBack = (): string => {
		const [first = '', ...rest] = held;

		held = '';

		return write(first) + rest.map(step).join('');
	};

	const step = (char: string): string => {
		if (held) {
			held += char;

			if (held === CLOSING) {
				held = '';
				isAfterMark = true;

				return '';
			}

			if (!couldBeMark(held) || char === '\n' || held.length > MAX_MARK_CHARS) {
				return giveBack();
			}

			if (!isWholeTag(held)) {
				return '';
			}

			const mark = parseMark(held);

			if (!mark) {
				return giveBack();
			}

			marks.push(mark);
			held = '';
			isAfterMark = true;

			return '';
		}

		// The mark had a line of its own: its end goes with it
		if (isAfterMark) {
			if (char === ' ' || char === '\t' || char === '\r') {
				return '';
			}

			isAfterMark = false;

			if (char === '\n') {
				line = '';

				return '';
			}
		}

		if (char === '<' && canStart()) {
			held = char;

			return '';
		}

		return write(char);
	};

	return {
		marks,
		push: (chunk) => [...chunk].map(step).join(''),
		flush: () => (held ? giveBack() : ''),
	};
};

const readWhole = (text: string): { shown: string; marks: WorkMark[] } => {
	// Most text has none
	if (!/<\/?work/.test(text)) {
		return { shown: text, marks: [] };
	}

	const filter = createMarkFilter();
	const shown = filter.push(text) + filter.flush();

	return { shown, marks: filter.marks };
};

/** A reply's mark: the last one, when a session wrote more than one. */
export const readWorkMark = (text: string): WorkMark | null => readWhole(text).marks.at(-1) ?? null;

export const stripWorkMarks = (text: string): string => readWhole(text).shown;
