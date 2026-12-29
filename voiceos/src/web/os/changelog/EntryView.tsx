// One entry: how it stands, what changed step by step, the messages, the conversations it was in, and
// what the developer can correct.
import { useEffect, useState } from 'react';
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import { findRefusal, useCrew } from '../../crew/api.js';
import {
	canSplitAt,
	countFoldedSteps,
	type ChangelogConversation,
	type ChangelogDetail,
	type ChangelogItem,
	type ChangelogShown,
	type ChangelogStep,
	describePaused,
	describePlace,
	describeState,
	describeSummary,
	describeUnread,
	type EntryAddress,
	type EntryLink,
	findLastPart,
	formatMoment,
	isYours,
	labelItem,
	labelStep,
	type Moment,
	sessionRefOf,
	toEntryId,
	toMoment,
} from '../../crew/changelog.js';
import { titleOf } from '../../crew/everywhere.js';
import { ResultLine } from '../../crew/common.js';
import { countOf } from '../../count.js';
import { useNow } from '../../use-now.js';
import { useOsActions, useOverview, usePane } from '../os-context.js';
import { useCrewMachines } from '../crew/use-crew-machines.js';
import { SideFrame } from '../SideFrame.js';
import { openByRefActionOf } from '../tools/session-tools.js';
import { askJump, useCorrections } from './changelog-store.js';
import { TitleForm } from './TitleForm.js';

const POLL_MS = 5_000;

// Opens the session a moment was in and scrolls to it; null for one crew no longer lists.
type OpenMoment = (moment: Moment) => (() => void) | null;

const useOpenMoment = (workstream: string): OpenMoment => {
	const { run, close } = usePane();
	const { isSmall } = useOsActions();
	const { sessions, tasks } = useOverview();

	return (moment) => {
		const { ref } = moment;
		const isListed =
			sessions.some((session) => session.ref === ref) || tasks.some((task) => task.ref === ref);

		if (!isListed) {
			return null;
		}

		return () => {
			askJump(moment);

			if (ref !== workstream) {
				run(openByRefActionOf(ref), { ref });
			} else if (isSmall) {
				// The big card already, under this one.
				close();
			}
		};
	};
};

// Its session is gone, or it is a removed workstream's
const CANNOT_OPEN = "Can't be opened from here";

interface StepRowProps {
	step: ChangelogStep;
	item: ChangelogItem | undefined;
	at: string;
	now: number;
	openMoment: OpenMoment;
	// null: nothing to split here.
	onSplit: (() => void) | null;
}

const StepRow = ({ step, item, at, now, openMoment, onSplit }: StepRowProps) => {
	const [isOpen, setIsOpen] = useState(false);
	const go = item ? openMoment(toMoment(at, item)) : null;

	return (
		<li className="cl-step">
			<button
				type="button"
				className="cl-step-head"
				aria-expanded={isOpen}
				disabled={!item}
				onClick={() => setIsOpen((value) => !value)}
			>
				<span className="cl-kind">{labelStep(step.kind)}</span>
				<span className="cl-text">
					<span>{step.text}</span>
					<small>
						{formatMoment(step.at, now)}
						{item && ` · ${describePlace(item.session)}`}
					</small>
				</span>
				{item && <span className="c-dim">{isOpen ? 'Hide' : 'Show'}</span>}
			</button>
			{isOpen && item && (
				<div className="cl-source">
					<small>{labelItem(item.kind)}</small>
					<p>{item.text}</p>
					{!go && <small>{CANNOT_OPEN}</small>}
					<div className="os-btns">
						{go && (
							<button type="button" className="btn sm ghost" onClick={go}>
								Open in the conversation
							</button>
						)}
						{onSplit && (
							<button type="button" className="btn sm ghost" onClick={onSplit}>
								Split off from here
							</button>
						)}
					</div>
				</div>
			)}
		</li>
	);
};

interface StepsProps {
	entry: ChangelogDetail;
	at: string;
	now: number;
	openMoment: OpenMoment;
	// null: a removed workstream's, which nothing corrects.
	onSplit: ((item: number) => void) | null;
}

const Steps = ({ entry, at, now, openMoment, onSplit }: StepsProps) => {
	const [isUnfolded, setIsUnfolded] = useState(false);
	const { steps } = entry;
	const folded = countFoldedSteps(steps.length);
	const items = new Map(entry.items.map((item) => [item.seq, item]));

	if (steps.length === 0) {
		return null;
	}

	return (
		<section>
			<div className="cl-fold">
				<h4 className="cl-h">
					What changed
					{folded > 0 && (
						<span>
							{isUnfolded
								? countOf(steps.length, 'step')
								: `last ${steps.length - folded} of ${steps.length}`}
						</span>
					)}
				</h4>
				{folded > 0 && (
					<button
						type="button"
						className="btn sm ghost"
						aria-expanded={isUnfolded}
						onClick={() => setIsUnfolded((value) => !value)}
					>
						{isUnfolded ? 'Show fewer' : 'Show all'}
					</button>
				)}
			</div>
			<ol className="cl-steps">
				{steps.map((step, index) =>
					isUnfolded || index >= folded ? (
						<StepRow
							key={`${step.item}-${index}`}
							step={step}
							item={items.get(step.item)}
							at={at}
							now={now}
							openMoment={openMoment}
							onSplit={onSplit && canSplitAt(entry, step.item) ? () => onSplit(step.item) : null}
						/>
					) : null,
				)}
			</ol>
		</section>
	);
};

const Recorded = ({ items, now }: { items: ChangelogItem[]; now: number }) => {
	const [isOpen, setIsOpen] = useState(false);

	if (items.length === 0) {
		return null;
	}

	return (
		<section>
			<button
				type="button"
				className="cl-toggle"
				aria-expanded={isOpen}
				onClick={() => setIsOpen((value) => !value)}
			>
				<span>Everything recorded ({items.length})</span>
				<span className="c-dim">{isOpen ? 'Hide' : 'Show'}</span>
			</button>
			{isOpen && (
				<ol className="cl-messages">
					{items.map((item) => (
						<li key={item.seq} className={isYours(item.kind) ? 'is-yours' : ''}>
							<small>
								{labelItem(item.kind)} · {formatMoment(item.at, now)}
							</small>
							<p>{item.text}</p>
						</li>
					))}
				</ol>
			)}
		</section>
	);
};

interface ConversationRowProps {
	conversation: ChangelogConversation;
	entry: ChangelogDetail;
	at: string;
	now: number;
	openMoment: OpenMoment;
}

const ConversationRow = ({ conversation, entry, at, now, openMoment }: ConversationRowProps) => {
	const { session, from, text } = conversation;
	const first = entry.items.find(
		(item) => item.session === session && item.conversation === conversation.conversation,
	);
	const go = first ? openMoment(toMoment(at, first)) : null;

	return (
		<button
			type="button"
			className="cl-card"
			data-ref={sessionRefOf(at, session)}
			disabled={!go}
			onClick={() => go?.()}
		>
			<span className="cl-text">
				<small>
					{describePlace(session)} · {formatMoment(from, now)}
				</small>
				<span className="cl-clamp">{text}</span>
			</span>
			<span className="c-dim">{go ? 'Open' : CANNOT_OPEN}</span>
		</button>
	);
};

interface LinkRowProps {
	link: EntryLink;
	label: string;
	at: string;
}

const LinkRow = ({ link, label, at }: LinkRowProps) => {
	const { run } = usePane();

	return (
		<button
			type="button"
			className="cl-card is-link"
			onClick={() => run('open_entry', { entry: toEntryId({ at, n: link.n }) })}
		>
			<span className="cl-text">
				<small>{label}</small>
				<b>{link.title}</b>
				{link.summary && <span className="cl-clamp">{link.summary}</span>}
			</span>
		</button>
	);
};

interface CorrectionsProps {
	entry: ChangelogDetail;
	isRemoved: boolean;
	hasOthers: boolean;
}

const Corrections = ({ entry, isRemoved, hasOthers }: CorrectionsProps) => {
	const { run } = usePane();
	const [isRenaming, setIsRenaming] = useState(false);
	const lastPart = findLastPart(entry);

	if (isRenaming) {
		return (
			<TitleForm
				label="Title"
				initial={entry.title}
				action="Rename"
				onSave={(title) => {
					setIsRenaming(false);
					run('rename', { title });
				}}
				onCancel={() => setIsRenaming(false)}
			/>
		);
	}

	return (
		<section>
			<h4 className="cl-h">Correct this entry</h4>
			<div className="os-btns">
				{!isRemoved && (
					<>
						{entry.state !== 'done' && (
							<>
								<button type="button" className="btn sm" onClick={() => run('done')}>
									Mark as done
								</button>
								<button type="button" className="btn sm" onClick={() => run('close')}>
									Close as unfinished
								</button>
							</>
						)}
						{entry.state !== 'open' && (
							<button type="button" className="btn sm" onClick={() => run('continue')}>
								Continue
							</button>
						)}
						<button type="button" className="btn sm" onClick={() => setIsRenaming(true)}>
							Rename
						</button>
						{entry.continues && (
							<button type="button" className="btn sm" onClick={() => run('unlink')}>
								Remove the link
							</button>
						)}
						{hasOthers && (
							<button type="button" className="btn sm" onClick={() => run('pick_join')}>
								Join with another
							</button>
						)}
						{lastPart !== null && (
							<button
								type="button"
								className="btn sm"
								onClick={() => run('split', { item: String(lastPart) })}
							>
								Split off the last part
							</button>
						)}
					</>
				)}
				<button type="button" className="btn sm ghost" onClick={() => run('delete')}>
					Delete…
				</button>
			</div>
		</section>
	);
};

interface EntryViewProps {
	address: EntryAddress;
	// The big card's: the session this card is beside.
	workstream: string;
	// Why no summary is being written, as its list says it.
	paused: string;
	// Whether its changelog has another entry to join it with.
	hasOthers: boolean;
}

export const EntryView = ({ address, workstream, paused, hasOthers }: EntryViewProps) => {
	const { at, n } = address;
	const { run } = usePane();
	const now = useNow();
	const corrections = useCorrections();
	const machines = useCrewMachines();
	const openMoment = useOpenMoment(workstream);
	const { data, reply, refresh } = useCrew<ChangelogShown>(
		readMachine(at),
		{ type: 'changelog_show', key: toLocalRef(at), n },
		{ pollMs: POLL_MS },
	);
	const back = { label: 'Changelog', go: () => run('list') };

	useEffect(refresh, [corrections, refresh]);

	if (!data) {
		return (
			<SideFrame label="Changelog entry" title="Changelog" sub={toLocalRef(at)} back={back}>
				<ResultLine reply={findRefusal(reply)} />
				{!reply && <p className="os-foot-note c-dim">Reading…</p>}
			</SideFrame>
		);
	}

	const { entry, removed: isRemoved } = data;
	const unread = describeUnread(entry);
	const isWaiting = !isRemoved && (entry.unread > 0 || entry.closing);
	const machine = readMachine(at);
	const place =
		machine === readMachine(workstream) ? data.ref : `${data.ref} on ${titleOf(machines, machine)}`;
	const elsewhere = at === workstream ? '' : place;
	const why = isWaiting ? describePaused(paused) : null;

	return (
		<SideFrame
			label="Changelog entry"
			title={entry.title}
			sub={[describeState(entry, now), isRemoved ? `${place}, removed` : elsewhere]
				.filter(Boolean)
				.join(' · ')}
			back={back}
		>
			<div className="cl-entry">
				<ResultLine reply={findRefusal(reply)} />
				{why && <p className="cl-paused">{why}</p>}
				<div>
					<p className="cl-summary">{describeSummary(entry)}</p>
					{unread && <small className="c-dim">{unread}</small>}
				</div>
				{(entry.continues || entry.continued_by.length > 0) && (
					<section className="cl-stack">
						<h4 className="cl-h">Same work, earlier or later</h4>
						{entry.continues && <LinkRow link={entry.continues} label="Continues" at={at} />}
						{entry.continued_by.map((link) => (
							<LinkRow key={link.n} link={link} label="Continued in" at={at} />
						))}
					</section>
				)}
				<Steps
					entry={entry}
					at={at}
					now={now}
					openMoment={openMoment}
					onSplit={isRemoved ? null : (item) => run('split', { item: String(item) })}
				/>
				<Recorded items={entry.items} now={now} />
				{entry.conversations.length > 0 && (
					<section className="cl-stack">
						<h4 className="cl-h">Conversations</h4>
						{entry.conversations.map((conversation) => (
							<ConversationRow
								key={`${conversation.session} ${conversation.conversation}`}
								conversation={conversation}
								entry={entry}
								at={at}
								now={now}
								openMoment={openMoment}
							/>
						))}
					</section>
				)}
				<Corrections entry={entry} isRemoved={isRemoved} hasOthers={hasOthers} />
			</div>
		</SideFrame>
	);
};
