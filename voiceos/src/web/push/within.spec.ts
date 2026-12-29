import { describe, expect, it } from 'bun:test';
import { within } from './within.js';

const never = () => new Promise<never>(() => undefined);

describe('within', () => {
	it('answered in time → the answer, and its signal stays quiet', async () => {
		let given: AbortSignal | undefined;

		expect(
			await within(5, async (signal) => {
				given = signal;

				return 'yes';
			}),
		).toBe('yes');
		await Bun.sleep(15);
		expect(given?.aborted).toBe(false);
	});

	it('never answered → given up on, and its signal says so', async () => {
		let given: AbortSignal | undefined;

		await expect(
			within(5, (signal) => {
				given = signal;

				return never();
			}),
		).rejects.toThrow('took too long');
		expect(given?.aborted).toBe(true);
	});

	it('given up on from outside, before or meanwhile → ends then', async () => {
		const outer = new AbortController();
		const waiting = within(60_000, never, outer.signal);

		outer.abort(new Error('enough'));
		await expect(waiting).rejects.toThrow('enough');
		await expect(within(60_000, async () => 'yes', outer.signal)).rejects.toThrow('enough');
	});
});
