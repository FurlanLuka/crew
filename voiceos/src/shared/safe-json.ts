/** Parsed JSON, or null for anything that is not. */
export const safeJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};
