// The page's one plural rule: "1 project", "2 projects", "1 thing needs".
export const countOf = (count: number, singular: string, plural = `${singular}s`): string =>
	`${count} ${count === 1 ? singular : plural}`;

// "This Mac and studio-mini", "This Mac, studio-mini and build-box".
export const joinNames = (names: string[]): string =>
	names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
