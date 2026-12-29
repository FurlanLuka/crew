import { safeJson } from '../shared/safe-json.js';

/** The object in a model's answer, whatever stands around it; null: there is none. */
export const readObject = (answer: string): unknown => {
	const start = answer.indexOf('{');
	const end = answer.lastIndexOf('}');

	return start < 0 || end < start ? null : safeJson(answer.slice(start, end + 1));
};
