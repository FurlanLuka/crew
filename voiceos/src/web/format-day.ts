// A day in crew's records, as the page says it: "Oct 24".
export const formatDay = (iso: string): string =>
	new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
