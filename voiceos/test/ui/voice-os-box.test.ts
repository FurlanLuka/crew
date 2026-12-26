// A session's stream and its box in a real browser: where the stream stands, files pasted and dropped, and a
// message too long to send.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { MAX_TEXT_CHARS } from '../../src/shared/protocol.js';
import { SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	registerHarness,
	sessionOf,
	useFreshServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// `isHuge`: over what one file may be.
const handOver = (
	page: Page,
	kind: 'paste' | 'drop',
	files: { name: string; type: string; base64?: string; isHuge?: boolean }[],
) =>
	page.evaluate(
		(given) => {
			const data = new DataTransfer();

			for (const file of given.files) {
				const bytes = file.isHuge
					? new Uint8Array(20 * 1024 * 1024 + 1)
					: Uint8Array.from(atob(file.base64 ?? ''), (char) => char.charCodeAt(0));

				data.items.add(new File([bytes], file.name, { type: file.type }));
			}

			const target = document.querySelector('textarea') ?? document.body;
			const init = { bubbles: true, cancelable: true };

			target.dispatchEvent(
				given.kind === 'paste'
					? new ClipboardEvent('paste', { ...init, clipboardData: data })
					: new DragEvent('drop', { ...init, dataTransfer: data }),
			);
		},
		{ kind, files },
	);

const attached = () => h.server.store.state.attachments[SIGNALS] ?? [];

describe('the stream', () => {
	useFreshServer('test');

	it('opens at its end, follows new lines, and stays put once scrolled up', async () => {
		const say = (text: string) =>
			h.server.store.dispatch({ type: 'assistant_text', ref: SIGNALS, text });

		// Past what a session keeps: its length no longer changes as lines arrive
		for (let index = 0; index < 450; index++) {
			say(`line ${index}`);
		}

		const { context, page } = await open(`/chat/session/${SIGNALS}`);
		const stream = bigCard(page).locator('.os-stream');
		const isAtEnd = () =>
			stream.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2);

		const waitForEnd = async () => {
			const deadline = Date.now() + 5000;

			while (!(await isAtEnd())) {
				expect(Date.now()).toBeLessThan(deadline);
				await Bun.sleep(50);
			}
		};

		await stream.getByText('line 449').waitFor({ timeout: 5000 });
		await waitForEnd();
		say('the newest line');
		await stream.getByText('the newest line').waitFor({ timeout: 5000 });
		await waitForEnd();

		await stream.evaluate((el) => {
			el.scrollTop = el.scrollHeight / 2;
		});
		// The scroll event lands a frame later
		await Bun.sleep(200);
		say('while reading');
		await stream.getByText('while reading').waitFor({ state: 'attached', timeout: 5000 });
		await Bun.sleep(300);
		expect(await isAtEnd()).toBe(false);
		await context.close();
	});
});

describe('the box', () => {
	useFreshServer('test');

	it('a pasted image and a dropped file → a chip each, never words in the box; ✕ takes one off', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		await handOver(page, 'paste', [{ name: 'image.png', type: 'image/png', base64: PNG_BASE64 }]);
		await page.locator('.att-chip.thumb img').waitFor({ timeout: 5000 });
		await handOver(page, 'drop', [
			{ name: 'trace, full.log', type: 'text/plain', base64: btoa('x'.repeat(2048)) },
		]);
		await page.locator('.att-chip', { hasText: 'trace, full.log' }).waitFor({ timeout: 5000 });
		await waitUntil(() => attached().length === 2);
		expect(await bigCard(page).locator('textarea').inputValue()).toBe('');

		await page.getByRole('button', { name: 'Remove image.png' }).click();
		await waitUntil(() => attached().length === 1);
		await context.close();
	});

	it('one file too big and eleven small ones → ten go; the big one takes no room', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		await handOver(page, 'drop', [
			{ name: 'huge.bin', type: '', isHuge: true },
			...Array.from({ length: 11 }, (_, index) => ({
				name: `f${index}.txt`,
				type: 'text/plain',
				base64: btoa(`file ${index}`),
			})),
		]);
		await waitUntil(() => attached().length === 10);
		const refused = await page.locator('.att-chip.refused').allTextContents();

		expect(refused).toEqual([
			expect.stringContaining('over 20 MB'),
			expect.stringContaining('10 files at most'),
		]);
		await context.close();
	});

	it('a message too long → said, and it stays in the box', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
		const box = bigCard(page).locator('textarea');
		const long = 'x'.repeat(MAX_TEXT_CHARS + 1);

		await box.fill(long);
		await page
			.getByRole('alert')
			.filter({ hasText: 'Too long to send' })
			.waitFor({ timeout: 5000 });
		await box.press('Enter');
		await Bun.sleep(200);
		expect((await box.inputValue()).length).toBe(long.length);
		expect(sessionOf(SIGNALS).queue.some((queued) => queued.text.startsWith('xxx'))).toBe(false);
		await context.close();
	});
});

describe('the box', () => {
	useFreshServer();

	it.each([1280, 390])('at %s px → its hint is level with the buttons beside it', async (width) => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`, { width, height: 844 });

		await waitForTitle(page, 'signals');
		const middleOf = (selector: string) =>
			bigCard(page)
				.locator(selector)
				.first()
				.evaluate((el) => {
					const box = el.getBoundingClientRect();

					return box.top + box.height / 2;
				});
		const text = await middleOf('.os-box textarea');
		const button = await middleOf('.os-composer .os-voice');

		expect(Math.abs(text - button)).toBeLessThanOrEqual(1);
		await context.close();
	});
});
