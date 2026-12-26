// Where a binding's value comes from, in words, pure. Never the value itself: one typed as it is can
// carry a credential.
import type { CrewEnvRow } from './types.js';

const TOKEN = /\{\{\s*([^}]+?)\s*\}\}/g;

// One token as words: {{checkout-api}} → "checkout-api's URL", {{store-front/api.port}} →
// "store-front api's port", {{worktree}} → "the workstream's name".
const describeToken = (token: string): string => {
	if (token === 'worktree') {
		return "the workstream's name";
	}

	if (token === 'workspace') {
		return "the project's name";
	}

	const legacy = /^(url|port):(.+)$/.exec(token);
	const [target, part] = legacy
		? [legacy[2] ?? '', legacy[1] === 'port' ? 'port' : '']
		: token.split('.');
	const [project = '', server] = (target ?? '').split('/');
	const who = server ? `${project} ${server}` : project;

	switch (part) {
		case 'port':
			return `${who}'s port`;
		case 'host':
			return `${who}'s host`;
		default:
			return `${who}'s URL`;
	}
};

export const describeBindingSource = (value: string): string => {
	const tokens = [...value.matchAll(TOKEN)].map((match) => match[1] ?? '');

	if (tokens.length === 0) {
		return 'a fixed value';
	}

	const words = tokens.map(describeToken).join(' and ');

	return value.replace(TOKEN, '').trim() ? `${words}, inside a longer value` : words;
};

// Where crew env says a server's variable comes from: its own words ("from store-api (api)"), save the
// two it leaves as code and its old word for a workstream.
export const describeEnvSource = ({ source, detail }: CrewEnvRow): string => {
	if (source === 'override') {
		return 'set here';
	}

	if (detail === 'literal') {
		return 'a fixed value';
	}

	return source === 'binding' && detail?.startsWith('{{')
		? describeBindingSource(detail)
		: (detail || source).replace(/\bworkspace\b/g, 'workstream');
};
