// The changelog beside a main session: its list and search, one entry, picking what to join it with, or
// asking for the conversations held before it.
// It reads crew itself, live, and reports titles and states only.
import { useEffect, useMemo } from 'react';
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import { useCrew } from '../../crew/api.js';
import { type ChangelogList, readEntryId } from '../../crew/changelog.js';
import {
	type ChangelogFields,
	type ChangelogPaneData,
	readAt,
	toPaneData,
} from '../tools/changelog-tools.js';
import { useLiveReport } from '../use-live-report.js';
import type { ToolViewProps } from '../workspace/define-tool.js';
import { useCorrections } from './changelog-store.js';
import { EarlierView } from './EarlierView.js';
import { EntryList } from './EntryList.js';
import { EntryView } from './EntryView.js';
import { JoinView } from './JoinView.js';

const POLL_MS = 5_000;

export const ChangelogCard = ({
	fields,
	report,
}: ToolViewProps<ChangelogPaneData, ChangelogFields>) => {
	const { workstream, entry, isJoining = false, isAddingEarlier = false, words } = fields;
	const at = readAt(fields);
	const address = entry === undefined ? null : readEntryId(entry);
	const corrections = useCorrections();
	const list = useCrew<ChangelogList>(
		readMachine(at),
		{ type: 'changelog_ls', key: toLocalRef(at) },
		{ pollMs: POLL_MS },
	);
	const { refresh } = list;
	const named = useMemo(() => (list.data ? toPaneData(at, list.data) : null), [at, list.data]);
	// A poll that found nothing new hands over nothing: its answer is a new object every time.
	const told = JSON.stringify(named);

	useEffect(refresh, [corrections, refresh]);
	useLiveReport(
		useMemo(() => named, [told]),
		report,
	);

	if (!address && isAddingEarlier) {
		return <EarlierView workstream={workstream} list={list} />;
	}

	if (!address) {
		return <EntryList workstream={workstream} list={list} words={words ?? null} />;
	}

	return isJoining ? (
		<JoinView key={entry} n={address.n} list={list} />
	) : (
		<EntryView
			key={entry}
			address={address}
			workstream={workstream}
			paused={list.data?.paused ?? ''}
			hasOthers={(list.data?.entries.length ?? 0) > 1}
		/>
	);
};
