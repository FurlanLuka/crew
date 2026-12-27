// Home: what you can do as the big card, and beside it what needs you, what finished and what is at
// work. That column is part of this card, so it has no close of its own and gives its place to any card
// opened beside. A small screen is one column, what needs you first.
import { type ReactNode, useMemo } from 'react';
import { OPEN_CREW, useAskCrew } from './crew/ask-crew.js';
import {
	describeNeeds,
	describeWhere,
	hasNoProject,
	HOME_ACTION,
	type HomeData,
	type HomeGroup,
	type HomeRow,
	type HomeWay,
	listHomeGroups,
	toHomeData,
} from './home.js';
import { NeedRows } from './NeedRows.js';
import { NotificationsLine } from './NotificationsLine.js';
import { RowButton } from './RowButton.js';
import { useOsActions, useOverview, usePane } from './os-context.js';
import { useLiveReport } from './use-live-report.js';
import { VoiceBar } from './VoiceBar.js';
import type { ToolViewProps } from './workspace/define-tool.js';

const SETUP_WAY = {
	title: 'Set up your first project',
	does: 'Pick a repo. Setup works out how it installs and runs',
};

const Ways = ({ groups }: { groups: HomeGroup[] }) => {
	const { run } = usePane();
	const { fill } = useAskCrew();
	const { canTalk } = useOsActions();
	const press = ({ press }: HomeWay) =>
		press.kind === 'run' ? run(press.actionId) : fill(press.words);

	return (
		<div className="home-grid">
			{groups.map((group) => (
				<section key={group.head} className="home-group" aria-label={group.head}>
					<h3>{group.head}</h3>
					<p>{group.about}</p>
					<div className="home-rows">
						{group.ways.map((way) => (
							<RowButton
								key={way.title}
								title={canTalk && way.says ? `“${way.says}”` : way.title}
								sub={way.does}
								onPress={() => press(way)}
							/>
						))}
					</div>
				</section>
			))}
		</div>
	);
};

const Section = ({ head, children }: { head: string; children: ReactNode }) => (
	<section className="os-group" aria-label={head}>
		<div className="os-lbl">{head}</div>
		<div className="home-rows">{children}</div>
	</section>
);

const Rows = ({ rows, tone }: { rows: HomeRow[]; tone: 'good' | 'running' }) => {
	const { run } = usePane();

	return rows.map((row) => (
		<RowButton
			key={row.id}
			dot={tone}
			title={row.title}
			sub={row.sub}
			onPress={() => run(`open:${row.id}`)}
		/>
	));
};

const Now = ({ data }: { data: HomeData }) => {
	const { run } = usePane();

	return (
		<>
			{data.needs.length > 0 && (
				<Section head="needs you">
					<NeedRows rows={data.needs} onOpen={(id) => run(`open:${id}`)} />
				</Section>
			)}
			{data.finished.length > 0 && (
				<Section head="finished">
					<Rows rows={data.finished} tone="good" />
				</Section>
			)}
			{data.working.length > 0 && (
				<Section head="working">
					<Rows rows={data.working} tone="running" />
				</Section>
			)}
		</>
	);
};

// Nothing set up on any machine: the setup again, or, where it is never shown, Crew.
const FirstProject = () => {
	const { startSetup } = useOsActions();
	const { fill } = useAskCrew();

	return (
		<RowButton
			className="home-first"
			title={SETUP_WAY.title}
			sub={SETUP_WAY.does}
			onPress={startSetup ?? (() => fill('Set up my first project: '))}
		/>
	);
};

export const HomeCard = ({ data: loaded, report }: ToolViewProps<HomeData, object>) => {
	const overview = useOverview();
	const { isSmall, canTalk } = useOsActions();
	const { run, side } = usePane();
	const fresh = useMemo(() => (overview.isLoaded ? toHomeData(overview) : null), [overview]);
	const data = fresh ?? loaded;
	const groups = useMemo(() => listHomeGroups(data, location), [data]);
	const needsTitle = describeNeeds(data.needs.length);
	const where = describeWhere(data);

	useLiveReport(fresh, report);

	const ways = (
		<>
			{hasNoProject(data) && <FirstProject />}
			<Ways groups={groups} />
		</>
	);

	return (
		<div className="home">
			<section className="os-card os-main os-screen" aria-label="Home">
				<div className="os-card-head">
					<div className="os-head-text">
						<h2>
							{isSmall ? (
								<>
									{needsTitle}{' '}
									<span className={`dot ${data.needs.length > 0 ? 'needs' : 'good'}`} />
								</>
							) : (
								'What you can do'
							)}
						</h2>
						<p className="os-sub">{canTalk && !isSmall ? `${where} · click or say it` : where}</p>
					</div>
				</div>
				<div className="os-list home-list">
					{isSmall && <Now data={data} />}
					{isSmall ? (
						<section className="os-group" aria-label="What you can do">
							<div className="os-lbl">what you can do</div>
							{ways}
						</section>
					) : (
						ways
					)}
					<div className="os-list-end">
						{canTalk && (
							<button type="button" className="os-list-more" onClick={() => run(HOME_ACTION.say)}>
								Everything you can say
							</button>
						)}
						<button type="button" className="os-list-more" onClick={() => run(OPEN_CREW)}>
							Ask Setup
						</button>
					</div>
				</div>
				<NotificationsLine />
				<VoiceBar
					hint={
						isSmall
							? 'Say “what needs me”'
							: 'Say “what needs me”, or “ask Setup to add the signals repo”'
					}
				/>
			</section>
			{!isSmall && side === null && (
				<aside className="os-side home-side" aria-label="Now">
					<div className="os-card-head">
						<h3>{needsTitle}</h3>
					</div>
					<div className="os-side-body">
						<Now data={data} />
						{data.needs.length + data.finished.length + data.working.length === 0 && (
							<div className="os-item c-dim">Sessions at work and finished tasks show here.</div>
						)}
					</div>
				</aside>
			)}
		</div>
	);
};
