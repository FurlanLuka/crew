// A session's image, fetched through the server itself by its stored name — so it loads wherever the
// page is open, over the proxy on a phone too.
export const buildMediaUrl = (name: string): string =>
	`/media?${new URLSearchParams({ name }).toString()}`;
