// What matches the words typed, here first: the chips widen it to the project and to every machine's
// changelogs, removed workstreams' too.
import { useEffect, useMemo, useState } from 'react';
import { toLocalRef } from '../../../shared/machine-ref.js';
import {
	type ChangelogSearch,
	countMore,
	describeState,
	type FoundEntry,
	labelScope,
	listFound,
	listUnsearched,
	machinesFor,
	nextScopeOf,
	projectOf,
	type SearchScope,
	toSearchWords,
} from '../../crew/changelog.js';
import { useCrewEverywhere } from '../../crew/use-crew-everywhere.js';
import { countOf } from '../../count.js';
import { useNow } from '../../use-now.js';
import { useCrewMachines, useReachable } from '../crew/use-crew-machines.js';
import { usePane } from '../os-context.js';
import { type KeptSearch, keepSearch } from './changelog-store.js';

const SETTLE_MS = 300;
const SCOPES: SearchScope[] = ['workstream', 'project', 'all'];

const useSettled = (value: string): string => {
	const [settled, setSettled] = useState(value);

	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), SETTLE_MS);

		return () => clearTimeout(timer);
	}, [value]);

	return settled;
};

const FoundRow = ({ found, now }: { found: FoundEntry; now: number }) => {
	const { run } = usePane();
	const { result, where } = found;

	return (
		<button
			type="button"
			className="cl-card"
			data-found={found.id}
			onClick={() => run('open_entry', { entry: found.id })}
		>
			<span className="cl-text">
				<b>{result.title}</b>
				<span className="cl-clamp">
					{result.match.where === 'title' ? result.summary : result.match.text}
				</span>
				<small>{[describeState(result, now), where].filter(Boolean).join(' · ')}</small>
			</span>
		</button>
	);
};

interface MatchesProps {
	workstream: string;
	words: string;
	scope: SearchScope;
	onWiden: (scope: SearchScope) => void;
}

const Matches = ({ workstream, words, scope, onWiden }: MatchesProps) => {
	const now = useNow();
	const all = useCrewMachines();
	const machines = useMemo(() => machinesFor(scope, workstream, all), [scope, workstream, all]);
	const reads = useCrewEverywhere<ChangelogSearch>(useReachable(machines), {
		type: 'changelog_search',
		words,
		ref: toLocalRef(workstream),
		scope,
	});
	const found = listFound({ reads, machines, workstream });
	const isReading = reads.some((read) => read.reply === null);
	const unsearched = listUnsearched(reads, machines);
	const more = countMore(reads);
	const wider = nextScopeOf(scope);

	return (
		<>
			{found.map((each) => (
				<FoundRow key={each.id} found={each} now={now} />
			))}
			{more > 0 && (
				<p className="os-foot-note c-dim">
					{countOf(more, 'more entry', 'more entries')}. Add a word to narrow it down.
				</p>
			)}
			{isReading && <p className="os-foot-note c-dim">Searching…</p>}
			{!isReading && found.length === 0 && (
				<p className="os-foot-note c-dim">
					{unsearched.length > 0
						? 'Nothing matches where crew could look.'
						: 'Nothing matches. Try fewer words.'}
				</p>
			)}
			{unsearched.map((line) => (
				<p key={line} className="os-foot-note c-dim">
					{line}
				</p>
			))}
			{!isReading && wider && (
				<div className="os-btns">
					<button type="button" className="btn sm ghost" onClick={() => onWiden(wider)}>
						{wider === 'project' ? `Search all of ${projectOf(workstream)}` : 'Search everywhere'}
					</button>
				</div>
			)}
		</>
	);
};

interface SearchResultsProps {
	workstream: string;
	search: KeptSearch;
}

export const SearchResults = ({ workstream, search }: SearchResultsProps) => {
	const words = useSettled(toSearchWords(search.typed));
	const { scope } = search;
	const pick = (next: SearchScope): void => keepSearch(workstream, { ...search, scope: next });

	return (
		<>
			<fieldset className="os-tabs cl-scopes" aria-label="Where to search">
				{SCOPES.map((each) => (
					<button
						key={each}
						type="button"
						className="os-tab"
						aria-pressed={scope === each}
						onClick={() => pick(each)}
					>
						{labelScope(each, workstream)}
					</button>
				))}
			</fieldset>
			{/* Its own for each search: another's results are never shown as this one's. */}
			{words && (
				<Matches
					key={`${scope} ${words}`}
					workstream={workstream}
					words={words}
					scope={scope}
					onWiden={pick}
				/>
			)}
		</>
	);
};
