// A card follows its data live (the event stream) and hands each fresh snapshot to generative-ui, so
// voice reads what the eye sees. Only what it follows is reported, never the pane's own data: a report
// becomes that data, so one built from it would report itself again.
import { useEffect } from 'react';

export const useLiveReport = <T>(fresh: T | null, report: (data: T) => void): void => {
	useEffect(() => {
		if (fresh) {
			report(fresh);
		}
	}, [fresh, report]);
};
