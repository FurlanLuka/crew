// crew's own lines the server and the page both read.

// What crew says of a project or a workstream it does not have. Any other failure says nothing of it.
const NO_WORKSTREAM = /^Error: project '[^']+' (not found|has no workstream '[^']+')/m;

export const saysNoWorkstream = ({ code, stderr }: { code: number; stderr: string }): boolean =>
	code > 0 && NO_WORKSTREAM.test(stderr);
