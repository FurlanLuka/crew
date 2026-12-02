// The workstream on screen: its sidebar, a task's screen and tint, the tool chooser and the sheets.
import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Session, State } from '../../../shared/protocol.js';
import type { TaskInfo, ToolInfo } from '../../../shared/tasks.js';
import { createInitialState, createSession } from '../../../state/reducer.js';
import { Cockpit } from '../Cockpit.js';
import { AddToolSheet } from './AddToolSheet.js';
import { NewTaskSheet } from './NewTaskSheet.js';
import { ToolChooser, ToolsSection } from './ToolsSection.js';

const noop = () => undefined;

const task = (n: number, patch: Partial<TaskInfo> = {}): TaskInfo => ({
	n,
	id: `t${n}`,
	title: `Task ${n}`,
	status: 'not_started',
	budget: { spent: 0 },
	rounds: { count: 0 },
	created: '2026-12-01T10:00:00Z',
	updated: '2026-12-01T10:00:00Z',
	...patch,
});

const TOOLS: ToolInfo[] = [
	{ id: 'a1', name: 'Research', prompt: 'Research this.', last: 'task' },
	{ id: 'b2', name: 'QA this', prompt: 'QA it.' },
];

const session = (ref: string, patch: Partial<Session> = {}): Session => ({
	...createSession({ ref, label: ref, branch: 'b', cwd: '/w', dirs: [], isPinned: false }),
	status: 'idle',
	...patch,
});

const stateOf = (patch: Partial<State> = {}): State => {
	const sessions = [
		session('store/checkout'),
		session('store/checkout#2'),
		session('store/checkout#3'),
		session('admin/main'),
	];

	return {
		...createInitialState(),
		sessions: Object.fromEntries(sessions.map((item) => [item.ref, item])),
		order: ['store/checkout', 'admin/main'],
		active: ['store/checkout'],
		tools: TOOLS,
		tasks: {
			'store/checkout': [
				task(2, { status: 'working', summary: 'Comparing the two.', rounds: { count: 1 } }),
				task(3, { status: 'done', summary: 'It works.' }),
				task(1, { closed: '2026-12-01T10:05:00Z', title: 'Old spike' }),
			],
		},
		...patch,
	};
};

const renderCockpit = (state: State, ref: string) =>
	renderToStaticMarkup(
		<Cockpit session={state.sessions[ref] as Session} state={state} dispatch={noop} />,
	);

describe("the workstream's sidebar", () => {
	it('tools, the main session, the tasks newest first, a count of the closed ones', () => {
		const html = renderCockpit(stateOf(), 'store/checkout');

		expect(html).toMatch(
			/aria-label="Tools"[\s\S]*?>Research<[\s\S]*?>QA this<[\s\S]*?Main session[\s\S]*?aria-label="Tasks"[\s\S]*?data-ref="store\/checkout#3"[\s\S]*?Done[\s\S]*?data-ref="store\/checkout#2"[\s\S]*?Working/,
		);
		expect(html).toContain('>1 closed</button>');
		expect(html).not.toContain('Old spike');
		expect(html).toMatch(/ws-row on[^"]*" data-ref="store\/checkout" aria-current="true"/);
	});

	it('no panels of old: no notes, docs, elsewhere, voice or where', () => {
		const html = renderCockpit(stateOf(), 'store/checkout');

		for (const gone of [
			'aria-label="notes"',
			'Elsewhere',
			'aria-label="voice"',
			'>Where<',
			'cost',
		]) {
			expect(html).not.toContain(gone);
		}
	});

	it('no tools yet → the hint and a way to add the first', () => {
		const html = renderToStaticMarkup(
			<ToolsSection tools={[]} workstream="store/checkout" dispatch={noop} />,
		);

		expect(html).toContain('A tool is a prompt you saved on a button.');
		expect(html).toContain('>Add your first tool</button>');
	});
});

describe("a task's screen", () => {
	it('tinted, the way back to the main session, its number and title, its status block first', () => {
		const html = renderCockpit(stateOf(), 'store/checkout#2');

		expect(html).toContain('ws-cockpit is-task');
		expect(html).toContain('>‹ Main session</button>');
		expect(html).toMatch(/<h1[^>]*><span class="id">2<\/span>Task 2<\/h1>/);
		expect(html).toMatch(
			/aria-label="stream"[^>]*><section class="ws-pin" aria-label="Status">[\s\S]*?Working[\s\S]*?Comparing the two\./,
		);
		expect(html).toMatch(/ws-row on[^"]*" data-ref="store\/checkout#2" aria-current="true"/);
		expect(html).not.toContain('>Deactivate<');
	});

	it('its actions fit where it stands: done → Hand to the main session first', () =>
		expect(renderCockpit(stateOf(), 'store/checkout#3')).toMatch(
			/data-action="hand"[^>]*>Hand to the main session<[\s\S]*?data-action="start"[^>]*>Continue<[\s\S]*?data-action="close"/,
		));

	it('running → only Stop', () => {
		const state = stateOf();
		state.sessions['store/checkout#2'] = session('store/checkout#2', { status: 'running' });

		expect(renderCockpit(state, 'store/checkout#2')).toMatch(
			/ws-acts"><button[^>]*data-action="stop"[^>]*>Stop<\/button><\/div>/,
		);
	});

	it("the main session's screen is not tinted and has no status block", () => {
		const html = renderCockpit(stateOf(), 'store/checkout');

		expect(html).not.toContain('is-task');
		expect(html).not.toContain('ws-pin');
		expect(html).toContain('<h1>Main session</h1>');
	});
});

describe('the tool chooser', () => {
	const render = (tool: ToolInfo) =>
		renderToStaticMarkup(
			<ToolChooser
				tool={tool}
				workstream="store/checkout"
				dispatch={noop}
				onEdit={noop}
				onClose={noop}
			/>,
		);

	it('opens on where the tool ran last', () =>
		expect(render(TOOLS[0] as ToolInfo)).toMatch(
			/ws-opt "><input type="radio" name="where"\/><span>Here, in the main session[\s\S]*?ws-opt sel"><input type="radio" name="where" checked=""\/><span>In a new task/,
		));

	it('the first time: the main session', () =>
		expect(render(TOOLS[1] as ToolInfo)).toMatch(
			/ws-opt sel"><input[^>]*checked=""\/><span>Here, in the main session/,
		));

	it('Run, and Edit tool', () => {
		const html = render(TOOLS[0] as ToolInfo);

		expect(html).toContain('>Run</button>');
		expect(html).toContain('>Edit tool</button>');
	});
});

describe('the sheets', () => {
	it('New tool: a name and what it sends, never where it runs', () => {
		const html = renderToStaticMarkup(<AddToolSheet dispatch={noop} onClose={noop} />);

		expect(html).toContain('<h2>New tool</h2>');
		expect(html).toContain('Name on the button');
		expect(html).toContain('What it sends');
		expect(html).not.toContain('type="radio"');
		expect(html).toMatch(/disabled=""[^>]*>Add tool</);
	});

	it("a tool over a task's limits → said, and it cannot be saved (a task from it would be refused)", () => {
		const html = renderToStaticMarkup(
			<AddToolSheet
				dispatch={noop}
				tool={{ ...(TOOLS[0] as ToolInfo), name: 'n'.repeat(41) }}
				onClose={noop}
			/>,
		);

		expect(html).toContain('The name is over 40 characters.');
		expect(html).toMatch(/disabled=""[^>]*>Save</);
	});

	it('Edit tool: filled in, with Delete', () => {
		const html = renderToStaticMarkup(
			<AddToolSheet dispatch={noop} tool={TOOLS[0] as ToolInfo} onClose={noop} />,
		);

		expect(html).toContain('value="Research"');
		expect(html).toContain('>Delete</button>');
	});

	it('New task on a workstream: a title, what it is about, the context box unticked, no workstream picker', () => {
		const html = renderToStaticMarkup(
			<NewTaskSheet state={stateOf()} dispatch={noop} workstream="store/checkout" onClose={noop} />,
		);

		expect(html).toContain('<h2>New task</h2>');
		expect(html).toMatch(
			/<input type="checkbox"\/>Start with the main session&#x27;s context \(summarised\)/,
		);
		expect(html).not.toContain('<select');
		expect(html).toMatch(/disabled=""[^>]*>Save task</);
	});

	it('New task with no workstream on screen → a workstream picker, by project', () => {
		const html = renderToStaticMarkup(
			<NewTaskSheet state={stateOf()} dispatch={noop} onClose={noop} />,
		);

		expect(html).toMatch(
			/<optgroup label="store"><option value="store\/checkout" selected="">checkout<\/option><\/optgroup><optgroup label="admin">/,
		);
	});
});
