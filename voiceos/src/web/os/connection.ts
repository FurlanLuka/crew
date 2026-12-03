// How the Voice OS tab's event stream stands, pure. The stream's hello is the one sign it is live
// (and that everything shown must be read again); anything else that ends it is a reconnect, until
// a read says the page is signed out.
export type ConnectionStatus = 'connecting' | 'open' | 'reconnecting' | 'unauthorized';

export type ConnectionSignal = 'hello' | 'dropped' | 'unauthorized';

export const nextConnection = (
	status: ConnectionStatus,
	signal: ConnectionSignal,
): ConnectionStatus => {
	if (status === 'unauthorized') {
		return status;
	}

	switch (signal) {
		case 'hello':
			return 'open';
		case 'unauthorized':
			return 'unauthorized';
		case 'dropped':
			// The first connect has not been live yet: it is still connecting, not reconnecting.
			return status === 'connecting' ? 'connecting' : 'reconnecting';
	}
};

const RETRY_STEPS_MS = [1_000, 2_000, 5_000, 10_000];

// After the browser gave up on the stream (a 503, the server gone): wait longer each try.
export const retryDelay = (attempt: number): number =>
	RETRY_STEPS_MS[Math.min(attempt, RETRY_STEPS_MS.length - 1)] ?? 10_000;
