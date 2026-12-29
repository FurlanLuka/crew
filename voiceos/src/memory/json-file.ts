import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Write-then-rename: a crash mid-write leaves the previous file intact. `mode` is the file's from the
// moment it exists, for one that holds a secret.
export const writeJsonAtomic = (
	file: string,
	value: unknown,
	{ mode }: { mode?: number } = {},
): void => {
	// The folder of a secret, if this makes it, is the owner's alone too.
	mkdirSync(dirname(file), {
		recursive: true,
		...(mode === undefined ? {} : { mode: 0o700 }),
	});

	const temporaryFile = `${file}.${process.pid}.tmp`;

	if (mode !== undefined) {
		// One a crash left behind would keep its own mode.
		rmSync(temporaryFile, { force: true });
	}

	writeFileSync(
		temporaryFile,
		JSON.stringify(value, null, 2),
		mode === undefined ? undefined : { mode },
	);
	renameSync(temporaryFile, file);
};
