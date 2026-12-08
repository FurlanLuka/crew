// For one-line previews: what Markdown says, without its signs. The stream renders it instead.
export const stripMarkdown = (text: string): string =>
	text
		// Fences keep their content, lose the ``` lines.
		.replace(/^\s*(?:```|~~~).*$/gm, '')
		.replace(/`([^`]*)`/g, '$1')
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/^\s{0,3}#{1,6}\s+/gm, '')
		.replace(/^\s*>\s?/gm, '')
		.replace(/^\s*(?:[-*+]|\d+\.)\s+\[[ xX]\]\s+/gm, '')
		.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
		// Table separator rows go; cell pipes become gaps.
		.replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm, '')
		// Only table rows (lines that start with a pipe): "ls | wc -l" in prose keeps its pipe.
		.replace(/^[ \t]*\|(.*?)\|?[ \t]*$/gm, (_, cells: string) =>
			cells
				.split('|')
				.map((cell) => cell.trim())
				.join('  '),
		)
		// Emphasis only where it wraps words, so snake_case and 2 * 3 survive.
		.replace(/(^|[\s(])(\*\*|__)(?=\S)(.*?\S)\2(?=[\s).,;:!?]|$)/gm, '$1$3')
		.replace(/(^|[\s(])([*_])(?=\S)([^*_]*?\S)\2(?=[\s).,;:!?]|$)/gm, '$1$3')
		.replace(/~~(?=\S)([^~]*?\S)~~/g, '$1')
		.replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
		.replace(/\n{2,}/g, '\n')
		.trim();

const FENCE_PATTERN = /^\s*(?:```|~~~)/;

// A message written as lines (a task's hand-over: "Status: Done", "Branch task/…") keeps them:
// Markdown would run single line breaks into one paragraph. Fenced code is left as it is.
export const keepLineBreaks = (text: string): string => {
	let isInFence = false;

	return text
		.split('\n')
		.map((line, index, lines) => {
			if (FENCE_PATTERN.test(line)) {
				isInFence = !isInFence;

				return line;
			}

			const next = lines[index + 1];
			const isBroken = !isInFence && line.trim() !== '' && next !== undefined && next.trim() !== '';

			// Two trailing spaces: a hard break mid-paragraph, nothing at a list item's or heading's end.
			return isBroken && !FENCE_PATTERN.test(next) ? `${line.trimEnd()}  ` : line;
		})
		.join('\n');
};
