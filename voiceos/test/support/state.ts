import type { PendingAsk, Session, SessionStatus, State } from '../../src/shared/protocol.js';
import { isSdkAsk } from '../../src/shared/protocol.js';
import { createInitialState, createSession } from '../../src/state/reducer.js';
import { isSetupRef, toLocalRef } from '../../src/shared/machine-ref.js';

export interface FixtureWork {
	ref: string;
	request: string;
	minutesAgo: number;
	// Done with what it was last asked.
	idle?: boolean;
	// What the session last said.
	said?: string;
	// Words waiting behind its current work.
	queued?: string[];
}

export interface FixtureContext {
	view?: string;
	// Whose it is by default: permission on wrk1, the others on store-front/main.
	// command: a /clear Voice OS holds until the developer says yes.
	ask?: 'permission' | 'question' | 'plan' | 'command' | 'redirect';
	// The open question's option labels, when a case depends on them.
	options?: string[];
	askOn?: string;
	// A second permission, on that ref.
	alsoAsk?: string;
	stopped?: string[];
	needs?: string;
	needsSecondsAgo?: number;
	// What the `needs` session asked, as Voice OS wrote it down.
	asked?: string;
	// A worktree whose api server died on start (its web server runs).
	dev?: string;
	// The last thing the `needs` session wrote, when a case depends on it (a question with options).
	said?: string;
	// Voice OS offered to fix `ref`'s servers.
	offer?: { ref: string; secondsAgo: number };
	// That session's last command was blocked.
	denied?: string;
	work?: FixtureWork[];
	// Docs and artifacts sessions made, oldest first.
	docs?: { ref: string; url: string; title: string }[];
	// More sessions on this Mac than the four generic ones (a real-speech case names its own).
	extraRefs?: string[];
	// Sessions that are not active; every other one is (what a fixture meant before the active set).
	inactive?: string[];
	// The developer's own names for sessions, by full ref.
	names?: Record<string, string>;
	// Another machine, connected, with sessions of its own (full refs: "personal:store-front/main").
	machine?: { id: string; name: string; refs: string[] };
}

// What each idle fixture session was last asked: the work the developer names it by ("the ranking
// work") when the context gives it none of its own.
export const FIXTURE_REQUESTS: Record<string, string> = {
	setup: 'Check the crew setup and clean up housekeeping.',
	'store-front/main': 'Clean up the locale placeholders.',
	'store-front/wrk1': 'Measure the new search ranking.',
	'checkout-api/main': 'Add retry backoff to checkout.',
};

export const FIXTURE_REFS = ['setup', 'store-front/main', 'store-front/wrk1', 'checkout-api/main'];

const createPermissionAsk = (id: string, ref: string, at: number): PendingAsk => ({
	id,
	ref,
	at,
	kind: 'permission',
	toolName: 'Bash',
	summary: 'run git push',
	input: { command: 'git push' },
	suggestions: [],
});

const listPendingAsks = (context: FixtureContext, at: number): PendingAsk[] => {
	const asks: PendingAsk[] = [];

	if (context.ask === 'permission') {
		asks.push(createPermissionAsk('ask-1', context.askOn ?? 'store-front/wrk1', at));
	}

	if (context.ask === 'question') {
		asks.push({
			id: 'ask-1',
			ref: context.askOn ?? 'store-front/main',
			at,
			kind: 'question',
			input: {},
			questions: [
				{
					question: 'Where should events go?',
					multiSelect: false,
					options: (context.options ?? ['New table', 'Reuse orders', 'Defer']).map((label) => ({
						label,
					})),
				},
			],
		});
	}

	if (context.ask === 'plan') {
		asks.push({
			id: 'ask-1',
			ref: context.askOn ?? 'store-front/main',
			at,
			kind: 'plan',
			input: {},
			plan: 'Add an events table, backfill it, then switch reads over.',
		});
	}

	if (context.ask === 'command') {
		asks.push({
			id: 'ask-1',
			ref: context.askOn ?? 'store-front/main',
			at,
			kind: 'command',
			command: 'clear',
			text: '/clear',
		});
	}

	// redirect: Voice OS asked whether to stop the running work and switch to this.
	if (context.ask === 'redirect') {
		asks.push({
			id: 'ask-1',
			ref: context.askOn ?? 'store-front/main',
			at,
			kind: 'redirect',
			text: 'Fix the login bug first.',
			target: null,
		});
	}

	if (context.alsoAsk) {
		asks.push(createPermissionAsk('ask-2', context.alsoAsk, at));
	}

	return asks;
};

interface ResolveFixtureStatusParams {
	isStopped: boolean;
	isBlocked: boolean;
	work: FixtureWork | undefined;
}

const resolveFixtureStatus = ({
	isStopped,
	isBlocked,
	work,
}: ResolveFixtureStatusParams): SessionStatus => {
	if (isStopped) {
		return 'stopped';
	}

	if (isBlocked) {
		return 'blocked';
	}

	return work && !work.idle ? 'running' : 'idle';
};

interface CreateFixtureSessionParams {
	ref: string;
	context: FixtureContext;
	asks: PendingAsk[];
	now: number;
}

const createFixtureSession = ({ ref, context, asks, now }: CreateFixtureSessionParams): Session => {
	const work = context.work?.find((candidate) => candidate.ref === ref);
	const isWaitingOnUser = context.needs === ref;
	const said = isWaitingOnUser ? context.said : work?.said;
	// A pending ask holds its session's turn open (the reducer's ask_opened).
	const isBlocked = asks.some((ask) => ask.ref === ref && isSdkAsk(ask));
	const status = resolveFixtureStatus({
		isStopped: context.stopped?.includes(ref) ?? false,
		isBlocked,
		work,
	});

	return {
		...createSession({
			ref,
			label: ref,
			branch: `crew/${ref}`,
			cwd: `/w/${ref}`,
			dirs: [],
			isPinned: isSetupRef(ref),
		}),
		status,
		needsUser: isWaitingOnUser
			? {
					text: context.asked
						? context.asked
						: context.said
							? 'asks: which approach should I take?'
							: 'checkout api main asks: deploy the fix to staging?',
					at: now - (context.needsSecondsAgo ?? 60) * 1000,
				}
			: null,
		requests: work
			? [{ text: work.request, at: now - work.minutesAgo * 60_000 }]
			: FIXTURE_REQUESTS[ref]
				? [{ text: FIXTURE_REQUESTS[ref], at: now - 30 * 60_000 }]
				: [],
		stream: [
			...(said ? [{ id: 'said', at: now - 1000, kind: 'text' as const, text: said }] : []),
			// Docs this session made, oldest first (the newest is what "open the doc" opens).
			...(context.docs ?? [])
				.filter((doc) => doc.ref === ref)
				.map((doc, index) => ({
					id: `doc-${index}`,
					at: now - 5000 + index,
					kind: 'doc' as const,
					url: doc.url,
					title: doc.title,
				})),
		],
		queue: (work?.queued ?? []).map((text, index) => ({
			id: `queued-${index}`,
			text,
			at: now - 10_000,
		})),
	};
};

export const createFixtureState = (context: FixtureContext = {}, now = Date.now()): State => {
	// Crew's generic example worktrees, all idle, plus whatever the context sets up.
	const asks = listPendingAsks(context, now - 30_000);
	const order = [
		...FIXTURE_REFS,
		...(context.extraRefs ?? []).filter((ref) => !FIXTURE_REFS.includes(ref)),
		...(context.machine?.refs ?? []),
	];
	const sessions = Object.fromEntries(
		order.map((ref) => {
			const session = createFixtureSession({ ref, context, asks, now });

			// Another machine's session is labelled by its local ref, as the remote reports it.
			return [ref, { ...session, label: toLocalRef(ref) }];
		}),
	);

	return {
		...createInitialState(),
		sessions,
		order,
		asks,
		denials: context.denied
			? [
					{
						id: 'denied-1',
						ref: context.denied,
						toolName: 'Bash',
						summary: 'rm -rf dist',
						at: now - 20_000,
					},
				]
			: [],
		devServers: context.dev
			? {
					[context.dev]: [
						{
							name: 'api',
							port: 4100,
							url: null,
							state: 'died',
							detail: 'Error: connect ECONNREFUSED 127.0.0.1:5432',
						},
						{ name: 'web', port: 4101, url: null, state: 'running', detail: null },
					],
				}
			: {},
		devOffer: context.offer
			? { ref: context.offer.ref, servers: ['api'], at: now - context.offer.secondsAgo * 1000 }
			: null,
		view: context.view ? { kind: 'session', ref: context.view } : { kind: 'active' },
		focus: context.view ?? null,
		active: order.filter((ref) => !isSetupRef(ref) && !context.inactive?.includes(ref)),
		...(context.names ? { names: context.names } : {}),
		...(context.machine
			? {
					machines: {
						[context.machine.id]: {
							id: context.machine.id,
							host: `dev@${context.machine.id}`,
							name: context.machine.name,
							status: 'connected' as const,
							detail: null,
							since: 0,
						},
					},
				}
			: {}),
	};
};
