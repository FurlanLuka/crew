// A sentence for Crew, pure: one that ends in a space is left for the developer to finish.
export const isToFinish = (words: string): boolean => words.endsWith(' ');

// As a row shows it: "Rename store/main to…".
export const labelOf = (words: string): string =>
	isToFinish(words) ? `${words.trimEnd().replace(/[:,]$/, '')}…` : words;
