export type Provider = 'Jev' | 'Anthropic' | 'Soniox';

export type KeyProblem = 'missing' | 'refused';

// The person is told which key to look at and what is wrong with it, never the key itself.
export class ProviderKeyError extends Error {
	constructor(
		readonly provider: Provider,
		readonly problem: KeyProblem,
	) {
		super(problem === 'missing' ? `${provider} has no key` : `${provider} did not accept its key`);
	}
}

export const isKeyRefusal = (status: number): boolean => status === 401 || status === 403;
