export const formatAge = (durationMs: number): string => {
	const seconds = Math.max(0, Math.round(durationMs / 1000));

	if (seconds < 60) {
		return `${seconds}s`;
	}

	const minutes = Math.round(seconds / 60);

	if (minutes < 90) {
		return `${minutes}m`;
	}

	const hours = Math.round(minutes / 60);

	return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
};
