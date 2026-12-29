// The changelog's list: what is in progress, what was left, what was done; with words in the search box,
// what matches them instead.
import { useEffect, useState } from 'react';
import { findRefusal, type UseCrew } from '../../crew/api.js';
import {
	type ChangelogEntry,
	type ChangelogList,
	describeBackfill,
	describePaused,
	describeUnreadable,
	describePlaces,
	describeSummary,
	describeUnread,
	formatLocalDay,
	formatMoment,
	groupEntries,
	isReadingEarlier,
	toEntryId,
	toSearchWords,
} from '../../crew/changelog.js';
import { ResultLine } from '../../crew/common.js';
import { useNow } from '../../use-now.js';
import { usePane } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';
import { keepSearch, toggleLeft, useIsLeftUnfolded, useKeptSearch } from './changelog-store.js';
import { SearchResults } from './SearchResults.js';
import { TitleForm } from './TitleForm.js';

interface EntryRowProps {
	entry: ChangelogEntry;
	now: number;
	onOpen: () => void;
}

const LinkLine = ({ entry }: { entry: ChangelogEntry }) => {
	const next = entry.continued_by.at(-1);

	return (
		<>
			{entry.continues && <small>Continues “{entry.continues.title}”</small>}
			{next && <small>Continued in “{next.title}”</small>}
		</>
	);
};

const OpenRow = ({ entry, now, onOpen }: EntryRowProps) => {
	const unread = describeUnread(entry);

	return (
		<button type="button" className="cl-card" data-entry={entry.n} onClick={onOpen}>
			<span className={`dot ${entry.active ? 'running' : 'off'}`} />
			<span className="cl-text">
				<b>{entry.title}</b>
				<span className="cl-clamp">{describeSummary(entry)}</span>
				{entry.latest && <span className="cl-latest cl-clamp">You: {entry.latest}</span>}
				<small>
					{entry.closing ? 'Wrapping up' : formatMoment(entry.updated, now)}
					{entry.places.length > 0 && ` · ${describePlaces(entry.places)}`}
				</small>
				{unread && <small>{unread}</small>}
				<LinkLine entry={entry} />
			</span>
		</button>
	);
};

interface LeftRowProps extends EntryRowProps {
	// null: a removed workstream's, which nothing corrects.
	correct: ((action: 'continue_entry' | 'close_entry') => void) | null;
}

const LeftRow = ({ entry, now, onOpen, correct }: LeftRowProps) => (
	<div className="cl-card is-left" data-entry={entry.n}>
		<button type="button" className="cl-text cl-press" onClick={onOpen}>
			<b>{entry.title}</b>
			<span className="cl-clamp">{describeSummary(entry)}</span>
			<small>
				{[describePlaces(entry.places), formatLocalDay(entry.updated, now)]
					.filter(Boolean)
					.join(' · ')}
			</small>
		</button>
		{correct && (
			<span className="cl-left-btns">
				<button
					type="button"
					className="btn sm"
					aria-label={`Continue ${entry.title}`}
					onClick={() => correct('continue_entry')}
				>
					Continue
				</button>
				<button
					type="button"
					className="btn sm ghost"
					aria-label={`Close ${entry.title} as unfinished`}
					title="Moves to Done, shown as unfinished"
					onClick={() => correct('close_entry')}
				>
					Close
				</button>
			</span>
		)}
	</div>
);

const DoneRow = ({ entry, now, onOpen }: EntryRowProps) => (
	<button type="button" className="cl-done" data-entry={entry.n} onClick={onOpen}>
		<span className="cl-day">{formatLocalDay(entry.done ?? entry.updated, now)}</span>
		<span className="cl-text">
			<b>{entry.title}</b>
			<span className="cl-clamp">
				<em>{entry.outcome || 'Done'}.</em> {describeSummary(entry)}
			</span>
			<LinkLine entry={entry} />
		</span>
	</button>
);

interface EntriesProps {
	workstream: string;
	list: UseCrew<ChangelogList>;
}

const Entries = ({ workstream, list }: EntriesProps) => {
	const { run } = usePane();
	const now = useNow();
	const isLeftUnfolded = useIsLeftUnfolded(workstream);
	const { data, reply } = list;

	if (!data) {
		return (
			<>
				<ResultLine reply={findRefusal(reply)} />
				{!reply && <p className="os-foot-note c-dim">Reading…</p>}
			</>
		);
	}

	const { open, left, done } = groupEntries(data.entries);
	const idOf = (entry: ChangelogEntry): string => toEntryId({ at: workstream, n: entry.n });
	const openEntry = (entry: ChangelogEntry): void => run('open_entry', { entry: idOf(entry) });
	const paused = describePaused(data.paused);
	const unreadable = describeUnreadable(data.backfill);
	const isReading = isReadingEarlier(data);

	return (
		<>
			<ResultLine reply={findRefusal(reply)} />
			{paused && <p className="cl-paused">{paused}</p>}
			{data.backfill && isReading && (
				<div className="cl-reading" role="status">
					<span>{describeBackfill(data.backfill, data.paused !== '')}</span>
					<button type="button" className="btn sm" onClick={() => run('stop_earlier')}>
						Stop
					</button>
				</div>
			)}
			{data.entries.length === 0 && (
				<p className="os-foot-note c-dim">
					{isReading
						? 'Nothing here yet. Entries appear as the conversations are read.'
						: 'Nothing here yet. Entries appear as you work in this workstream. What is recorded is kept on its machine, and Claude Sonnet sums it up on your Claude plan.'}
				</p>
			)}
			{open.length > 0 && <h4 className="cl-h">In progress</h4>}
			{open.map((entry) => (
				<OpenRow key={entry.n} entry={entry} now={now} onOpen={() => openEntry(entry)} />
			))}
			{/* Put down some time ago: there when looked for, never ahead of what was done */}
			{left.length > 0 && (
				<div className="cl-fold">
					<h4 className="cl-h">
						Left unfinished <span>{left.length}</span>
					</h4>
					<button
						type="button"
						className="btn sm ghost"
						aria-expanded={isLeftUnfolded}
						aria-label={isLeftUnfolded ? 'Hide unfinished work' : 'Show unfinished work'}
						onClick={() => toggleLeft(workstream)}
					>
						{isLeftUnfolded ? 'Hide' : 'Show'}
					</button>
				</div>
			)}
			{isLeftUnfolded &&
				left.map((entry) => (
					<LeftRow
						key={entry.n}
						entry={entry}
						now={now}
						onOpen={() => openEntry(entry)}
						correct={data.removed ? null : (name) => run(name, { n: String(entry.n) })}
					/>
				))}
			{done.length > 0 && <h4 className="cl-h">Done</h4>}
			<div>
				{done.map((entry) => (
					<DoneRow key={entry.n} entry={entry} now={now} onOpen={() => openEntry(entry)} />
				))}
			</div>
			{!data.removed && !isReading && (
				<div className="cl-earlier">
					{unreadable && <span>{unreadable}</span>}
					<button
						type="button"
						className={data.entries.length === 0 ? 'btn sm' : 'btn sm ghost'}
						onClick={() => run('earlier')}
					>
						{unreadable ? 'Try again' : 'Add earlier conversations'}
					</button>
				</div>
			)}
		</>
	);
};

interface EntryListProps extends EntriesProps {
	// What a request in words looked for; the box takes it over.
	words: string | null;
}

export const EntryList = ({ workstream, list, words }: EntryListProps) => {
	const { run } = usePane();
	const search = useKeptSearch(workstream);
	const [isAdding, setIsAdding] = useState(false);
	const isSearching = toSearchWords(search.typed) !== '';

	useEffect(() => {
		if (words) {
			keepSearch(workstream, { typed: words, scope: 'workstream' });
		}
	}, [workstream, words]);

	return (
		<SideFrame
			label="Changelog"
			headAction={
				list.data && (
					<button
						type="button"
						className="btn sm"
						aria-expanded={isAdding}
						onClick={() => setIsAdding((value) => !value)}
					>
						Add entry
					</button>
				)
			}
		>
			<input
				type="search"
				className="cl-search"
				aria-label="Search the changelog"
				placeholder="Search what was done and decided"
				value={search.typed}
				onChange={(event) => keepSearch(workstream, { ...search, typed: event.target.value })}
			/>
			{isAdding && (
				<TitleForm
					label="What are you working on?"
					placeholder="Phone alerts on a real phone"
					action="Add"
					onSave={(title) => {
						setIsAdding(false);
						run('add', { title });
					}}
					onCancel={() => setIsAdding(false)}
				/>
			)}
			{isSearching ? (
				<SearchResults workstream={workstream} search={search} />
			) : (
				<Entries workstream={workstream} list={list} />
			)}
		</SideFrame>
	);
};
