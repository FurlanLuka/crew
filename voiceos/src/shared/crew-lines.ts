// crew's own lines the server and the page both read.

export interface Gone {
	// The name it was given instead; null: removed.
	movedTo: string | null;
}

// What crew says of a project or a workstream it does not have. Any other failure says nothing of it.
const NO_WORKSTREAM =
	/^Error: project '([^']+)' (?:not found|has no workstream '[^']+'(?:: it is '([^']+)' now)?)/m;

// null: crew has it, or did not say.
export const readGone = ({ code, stderr }: { code: number; stderr: string }): Gone | null => {
	const said = code > 0 ? NO_WORKSTREAM.exec(stderr) : null;

	return said && { movedTo: said[2] ? `${said[1]}/${said[2]}` : null };
};
