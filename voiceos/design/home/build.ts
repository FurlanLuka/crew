// The home screen mockups: Chat's own stylesheet (read from a checkout's src/web) around the example
// screens in screen.js. Run: bun build.ts <path to src/web> <out dir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [web, out] = process.argv.slice(2) as [string, string];
const here = (name: string) => readFileSync(join(import.meta.dir, name), 'utf8');
const css = ['styles', 'session', 'crew', 'os', 'os-phone', 'os-pieces']
	.map((name) => readFileSync(join(web, `${name}.css`), 'utf8'))
	.concat(here('home.css'))
	.join('\n')
	.replace(/\/\*[\s\S]*?\*\//g, '')
	.replace(/\n\s*\n+/g, '\n');
const SEARCH = 'A mockup of a home screen for a chat app that runs coding sessions, shown as a wide window and a phone, in a dark interface with cards.';

const PAGES = [
	{
		screen: 'turn',
		title: 'Home: your turn',
		idea: 'Home is whatever is waiting on you, and you answer it right there. What finished and what is still working sits beside it. When nothing waits, the finished work moves to the front.',
		works: 'Answer something in the mockup and it moves to Working.',
		search: `${SEARCH} This one lists what waits for an answer, with the answers in place.`,
	},
	{
		screen: 'workstreams',
		title: 'Home: workstreams',
		idea: 'Home is a card for each workstream: what it is doing now, its tasks, and a link to its running app. The ones that need you come first.',
		works: 'Buttons do nothing here.',
		search: `${SEARCH} This one is a grid of project cards with state, tasks and app links.`,
	},
	{
		screen: 'about',
		title: 'Home: what crew can do',
		idea: 'Home says what crew does and what you can ask for, each one ready to press or say. What needs you stays in sight beside it, and comes first on the phone.',
		works: 'Buttons do nothing here.',
		search: `${SEARCH} This one explains what the app can do, with example requests to press or say.`,
	},
	{
		screen: 'learn',
		title: 'Home: learn by saying',
		idea: 'Home shows what needs you, or what you can do when nothing does. The first time, a row on top teaches five commands. Say one and it moves on, until you finish or close it.',
		works: 'Press the highlighted command to move on, as if you had said it. The answer buttons and the ✕ work too.',
		search: `${SEARCH} This one adds a first-time row that teaches voice commands one by one.`,
	},
	{
		screen: 'next',
		title: 'Home: what next',
		idea: 'Home starts with a message box for new work. Below it is one ranked list of what to do next: answer this, fix that, review this, start that.',
		works: 'Buttons do nothing here.',
		search: `${SEARCH} This one starts from a message box and a ranked list of next steps.`,
	},
];

mkdirSync(out, { recursive: true });

for (const page of PAGES) {
	const values: Record<string, string> = { ...page, css, js: here('screen.js') };

	writeFileSync(
		join(out, `home-${page.screen}.html`),
		here('frame.html').replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? ''),
	);
}
