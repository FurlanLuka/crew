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

const PAGES: ({ screen: string; title: string; idea: string; works: string; search: string } & {
	busy?: string;
	quiet?: string;
	names?: string[];
})[] = [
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
		idea: 'Home lists what you can do, with what needs you on the right. The first time, a row on top teaches five commands. Say one and it moves on, until you finish or close it.',
		works: 'Press the highlighted command to move on, as if you had said it. The ✕ closes the row.',
		search: `${SEARCH} This one adds a first-time row that teaches voice commands one by one.`,
	},
	{
		screen: 'start',
		title: 'Home: first project',
		idea: 'The first run on the real page. The row on top leads you from signing in to your first project running, and rings the thing to press. It follows you from screen to screen and goes away at the end.',
		works: 'Press the ringed button, or Next, to move on. The other buttons do nothing.',
		search: `${SEARCH} This one is a click-through of a first run, from signing in to a first project running.`,
		busy: 'It all works',
		quiet: 'An install fails',
		names: ['Get ready', 'Ask Crew', 'Pick your repos', 'An install fails', 'Open its session', 'Ask it something', 'Open the dev servers', 'Open the app', 'Go home', 'All set'],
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
	const isStart = page.screen === 'start';
	const values: Record<string, string> = {
		busy: 'Three things waiting',
		quiet: 'Nothing waiting',
		...page,
		names: JSON.stringify(page.names ?? []),
		css,
		js: here('screen.js').replace('{{start}}', () => (isStart ? here('start.js') : '')),
	};

	writeFileSync(
		join(out, `home-${page.screen}.html`),
		here('frame.html').replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? ''),
	);
}
