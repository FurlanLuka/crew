// The top bar: the wordmark (Sessions), the lists while there is no sidebar, Claude's usage, what needs you,
// Back and the gear.
import { useMemo } from 'react';
import type { ViewPane } from '../../shared/os-protocol.js';
import { TOOL } from '../../shared/os-tools.js';
import { GearIcon } from '../components/GearIcon.js';
import { countOf } from '../count.js';
import { WORDMARK } from './BareShell.js';
import { ListButtons } from './ListButtons.js';
import { listNeeds } from './needs.js';
import { useOsActions, useOverview } from './os-context.js';
import { describeUsageShort } from './status.js';
import { ROOT } from './tools/registry.js';
import { useResource } from './use-os.js';
import { useRootChip } from './use-root-chip.js';
import { useDictation, useSessionClient } from './workspace/use-workspace.js';

interface OsTopBarProps {
	main: ViewPane | undefined;
	side: ViewPane | undefined;
	// No sidebar holds them.
	hasLists: boolean;
	isOffline: boolean;
	canGoBack: boolean;
	onBack: () => void;
}

export const OsTopBar = ({ main, side, hasLists, isOffline, canGoBack, onBack }: OsTopBarProps) => {
	const workspace = useSessionClient();
	const overview = useOverview();
	const roots = useRootChip();
	const { isSmall } = useOsActions();
	// A card opened beside would end a dictation and drop its words.
	const isDictating = useDictation() !== null;
	const needs = useMemo(() => listNeeds(overview), [overview]);
	const usage = describeUsageShort(useResource({ kind: 'status' })?.data?.usage);
	const isOnHome = main?.tool === TOOL.home;
	const isOnSessions = main?.tool === TOOL.sessions;
	const isOnSettings = main?.tool === TOOL.settings;
	// Its pages light the gear too; from them it opens the settings, as any card does.
	const isInSettings = isOnSettings || main?.tool === TOOL.workstreams || main?.tool === TOOL.repos;

	// Needs you sits beside what is open, and its button closes it again. Each pane's action has its
	// root's id.
	const toggleNeeds = () => {
		if (side?.tool === TOOL.needsYou) {
			workspace.close(side.id);
		} else if (main) {
			workspace.runAction(main.id, main.resultId, ROOT.needs);
		} else {
			roots.run(ROOT.needs);
		}
	};

	const toggleSettings = () => {
		if (isOnSettings && canGoBack) {
			onBack();
		} else {
			roots.run(isOnSettings ? ROOT.home : ROOT.settings);
		}
	};

	return (
		<header className="os-top">
			{/* The phone's own back is Back (use-back.ts): its bar is the wordmark alone. */}
			<button
				type="button"
				className="os-brand"
				title="Sessions"
				aria-current={isOnSessions ? 'page' : undefined}
				disabled={isDictating}
				onClick={() => roots.run(ROOT.sessions)}
			>
				{WORDMARK}
			</button>
			{hasLists && <ListButtons className="os-top-lists" isDisabled={isOffline} />}
			<span className="os-grow" />
			{usage && !isSmall && (
				<span
					className="os-usage"
					title="This Mac's Claude usage: this week, and the 5-hour window"
				>
					{usage}
				</span>
			)}
			{/* Home lists them itself. */}
			{needs.length > 0 && !isOnHome && (
				<button
					type="button"
					className="btn needs sm"
					aria-label={`${countOf(needs.length, 'needs', 'need')} you`}
					aria-pressed={side?.tool === TOOL.needsYou}
					disabled={isDictating && side?.tool !== TOOL.needsYou}
					onClick={toggleNeeds}
				>
					<span className="dot needs" />
					{isSmall ? needs.length : `${countOf(needs.length, 'needs', 'need')} you`}
				</button>
			)}
			{!isSmall && (
				<button
					type="button"
					className="btn ghost sm os-back"
					disabled={!canGoBack}
					title="Back to what was open before (⌘Z undoes)"
					onClick={onBack}
				>
					← Back <span className="os-kbd">⌘Z</span>
				</button>
			)}
			{/* On Settings it goes back to what was open, as it came; with nothing behind it, Home. */}
			<button
				type="button"
				className="os-gear"
				aria-label="Settings"
				aria-current={isInSettings ? 'page' : undefined}
				disabled={isDictating || !(isOnSettings || roots.has(ROOT.settings))}
				onClick={toggleSettings}
			>
				<GearIcon size={18} />
			</button>
		</header>
	);
};
