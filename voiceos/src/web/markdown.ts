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
