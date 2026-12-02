// Home on a phone: every workstream under its project, as iOS lists go — each row its initials and
// dot, its name, the machine when it isn't this one, how long it has been at it, one line of where
// it stands and its task counts. The order is desktop Home's (listHomeSections): the groups made on
// the desktop's top bar first, each in its colour, then the projects. A tap opens the workstream:
// its main session and its tasks.
import type { GroupColor, State } from '../../../shared/protocol.js';
import { describePhoneCard } from '../../phone-home.js';
import type { Dispatch } from '../../types.js';
import { useNow } from '../../use-now.js';
import {
	describeHomeLead,
	describeTaskCounts,
	type HomeWorkstream,
	listHomeSections,
} from '../../workstream.js';

interface PhoneHomeProps {
	state: State;
	dispatch: Dispatch;
}

const Chevron = () => (
	<svg width="7" height="12" viewBox="0 0 10 16" aria-hidden="true">
		<path
			d="M2 1l6 7-6 7"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.2"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);

interface RowProps {
	state: State;
	dispatch: Dispatch;
	sessionRef: string;
	counts: string;
	now: number;
}

const WorkstreamRow = ({ state, dispatch, sessionRef: ref, counts, now }: RowProps) => {
	const card = describePhoneCard(state, ref, now);

	if (!card) {
		return null;
	}

	return (
		<button
			type="button"
			className={['ph-row', card.isWaiting ? 'waiting' : '', card.isActive ? '' : 'off']
				.filter(Boolean)
				.join(' ')}
			data-ref={ref}
			onClick={() =>
				dispatch({ type: 'switch_view', view: { kind: 'session', ref, from: 'active' } })
			}
		>
			<span className="ph-tile" aria-hidden="true">
				{card.initials}
				<i className={`dot ${card.dot}`} />
			</span>
			<span className="ph-text">
				<span className="ph-title">
					<b>{card.title}</b>
					{card.machine && <span className="ph-machine">{card.machine}</span>}
					{card.age && <span className="ph-age">{card.age}</span>}
				</span>
				<span className="ph-line">{card.line}</span>
				<span className="ph-counts">{counts}</span>
			</span>
			{card.isWaiting ? (
				<span className="ph-badge" aria-hidden="true" />
			) : (
				<span className="ph-go" aria-hidden="true">
					<Chevron />
				</span>
			)}
		</button>
	);
};

interface SectionProps {
	state: State;
	dispatch: Dispatch;
	name: string;
	color?: GroupColor;
	workstreams: HomeWorkstream[];
	now: number;
}

const Section = ({ state, dispatch, name, color, workstreams, now }: SectionProps) => (
	<section className="ph-section" data-color={color} aria-label={name}>
		<h2 className="ph-cap">
			{color && <span className="ph-swatch" aria-hidden="true" />}
			{name}
		</h2>
		<div className="ph-list">
			{workstreams.map((row) => (
				<WorkstreamRow
					key={row.ref}
					state={state}
					dispatch={dispatch}
					sessionRef={row.ref}
					counts={describeTaskCounts(row)}
					now={now}
				/>
			))}
		</div>
	</section>
);

export const PhoneHome = ({ state, dispatch }: PhoneHomeProps) => {
	const now = useNow();
	const { groups, projects } = listHomeSections(state);

	return (
		<section className="vo-view ph-home" aria-label="Home">
			<div className="ph-top">
				<h1>Home</h1>
				<span className="ph-lead">{describeHomeLead(state)}</span>
			</div>
			{groups.length === 0 && projects.length === 0 ? (
				<div className="vo-empty">
					<b>No workstreams yet</b>
					<p>
						A workstream is a line of work: its repos, one checkout and a main session, with tasks
						beside it. Make one in Set up on your computer.
					</p>
				</div>
			) : (
				<>
					{groups.map(({ group, workstreams }) => (
						<Section
							key={group.id}
							state={state}
							dispatch={dispatch}
							name={group.name}
							color={group.color}
							workstreams={workstreams}
							now={now}
						/>
					))}
					{projects.map((project) => (
						<Section
							key={project.name}
							state={state}
							dispatch={dispatch}
							name={project.name || 'Plain sessions'}
							workstreams={project.workstreams}
							now={now}
						/>
					))}
				</>
			)}
		</section>
	);
};
