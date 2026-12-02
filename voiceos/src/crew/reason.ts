// Why a crew command failed, in crew's own words: its stderr without the "Error: " crew prefixes,
// or the exit code when it said nothing. Pure.
export const readCrewReason = (stderr: string, code: number): string =>
	stderr.trim().replace(/^Error:\s*/, '') || `crew exited ${code}`;
