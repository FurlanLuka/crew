// Whether Claude Code is installed and signed in, read again every few seconds until it is: both
// happen in a terminal, with this page open.
import { useEffect, useState } from 'react';
import { API_PREFIX, type ApiClaudeStatus, claudeStatusSchema } from '../../api/schema.js';
import { describeClaudeStep } from './claude-step.js';

const POLL_MS = 3_000;

// isOn: false reads nothing.
export const useClaudeStatus = (isOn = true): ApiClaudeStatus | null => {
	const [status, setStatus] = useState<ApiClaudeStatus | null>(null);

	useEffect(() => {
		if (!isOn) {
			return;
		}

		let isAlive = true;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const read = async () => {
			const parsed = await fetch(`${API_PREFIX}/claude`)
				.then((response) => response.json())
				.then((body) => claudeStatusSchema.safeParse(body))
				.catch(() => null);

			if (!isAlive) {
				return;
			}

			if (parsed?.success) {
				setStatus(parsed.data);

				if (describeClaudeStep(parsed.data).isReady) {
					return;
				}
			}

			timer = setTimeout(() => void read(), POLL_MS);
		};

		void read();

		return () => {
			isAlive = false;
			clearTimeout(timer);
		};
	}, [isOn]);

	return status;
};
