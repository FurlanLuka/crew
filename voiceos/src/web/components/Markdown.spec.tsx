import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown, TextLink } from './Markdown.js';

const render = (text: string): string => renderToStaticMarkup(<Markdown text={text} />);

describe('Markdown', () => {
	it('renders GFM: headings, emphasis, lists, task lists, code, tables', () => {
		const html = render(
			[
				'## Result',
				'**Bold** and _em_ with `code`.',
				'- [x] done',
				'- [ ] todo',
				'```',
				'npm test',
				'```',
				'| a | b |',
				'| --- | --- |',
				'| 1 | 2 |',
			].join('\n'),
		);

		expect(html).toContain('<h2>Result</h2>');
		expect(html).toContain('<strong>Bold</strong>');
		expect(html).toContain('<em>em</em>');
		expect(html).toContain('<code>code</code>');
		expect(html).toContain('type="checkbox"');
		expect(html).toContain('<pre><code>npm test');
		expect(html).toContain('<table>');
		expect(html).toContain('<td>2</td>');
	});

	it('links open in a new tab, without a way back to the cockpit', () =>
		expect(render('[docs](https://example.com)')).toContain(
			'<a href="https://example.com" target="_blank" rel="noopener noreferrer">docs</a>',
		));

	it('a localhost link on another device → its text, and where it opens', () => {
		const html = renderToStaticMarkup(
			<TextLink
				href="http://localhost:4200"
				page={{ hostname: 'mac.tail1.ts.net', pathname: '/chat' }}
			>
				open it here
			</TextLink>,
		);

		expect(html).not.toContain('<a');
		expect(html).toContain('open it here');
		expect(html).toContain('opens only on the computer it runs on');
	});

	it('the page open on another device → a session’s localhost link is text there', () => {
		const before = Object.getOwnPropertyDescriptor(globalThis, 'location');

		Object.defineProperty(globalThis, 'location', {
			value: { hostname: 'mac.tail1.ts.net', pathname: '/chat' },
			configurable: true,
		});

		try {
			expect(render('[open it here](http://localhost:4200)')).not.toContain('<a');
			expect(render('[docs](https://example.com)')).toContain('<a');
		} finally {
			if (before) {
				Object.defineProperty(globalThis, 'location', before);
			} else {
				Reflect.deleteProperty(globalThis, 'location');
			}
		}
	});

	it('raw HTML is dropped, never rendered as elements', () => {
		const html = render('<img src=x onerror="alert(1)"> <script>alert(2)</script> after');

		expect(html).not.toContain('<img');
		expect(html).not.toContain('<script');
		expect(html).toContain('after');
	});

	it('a javascript: link loses its target', () =>
		expect(render('[x](javascript:alert(1))')).not.toContain('javascript:'));

	it('a half-streamed reply with an open fence → renders without throwing', () =>
		expect(render('Here:\n```ts\nconst a')).toContain('const a'));

	it('a Markdown image renders nothing: a server path the browser cannot load, shown as its own line instead', () => {
		const html = render('Look: ![login](/w/store/shots/login.png) done');

		expect(html).not.toContain('<img');
		expect(html).toContain('Look:');
	});
});
