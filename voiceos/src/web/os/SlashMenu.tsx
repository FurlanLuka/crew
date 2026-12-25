// The "/" menu above a session's box, in the tab's own look: the session's commands, then Voice OS's;
// and what a Voice OS command said back.
import type { MenuEntry } from '../slash-commands.js';
import type { SlashCommands } from '../use-slash-commands.js';
import { useLayoutEffect, useRef } from 'react';

const HEADS: Record<MenuEntry['source'], string> = {
	session: 'This session',
	'voice-os': 'Voice OS',
};

interface SlashMenuProps {
	slash: SlashCommands;
	// After a pick the box has the focus.
	onPicked: () => void;
}

export const SlashMenu = ({ slash, onPicked }: SlashMenuProps) => {
	const menu = useRef<HTMLDivElement>(null);

	// The arrows go past what fits.
	useLayoutEffect(() => {
		menu.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	}, [slash.selected]);

	return (
		<div ref={menu} className="os-slash" role="listbox" aria-label="Commands">
			{(['session', 'voice-os'] as const).map((source) => {
				const entries = slash.entries
					.map((entry, index) => ({ entry, index }))
					.filter(({ entry }) => entry.source === source);

				return (
					entries.length > 0 && (
						// biome-ignore lint/a11y/useSemanticElements: a listbox holds options and groups, never a fieldset.
						<div key={source} role="group" aria-label={HEADS[source]}>
							<div className="os-lbl" aria-hidden="true">
								{HEADS[source]}
							</div>
							{entries.map(({ entry, index }) => (
								// biome-ignore lint/a11y/useKeyWithClickEvents: the keys are the box's, which has the focus.
								<div
									key={entry.name}
									role="option"
									tabIndex={-1}
									aria-selected={index === slash.selected}
									className={`os-row-btn ${index === slash.selected ? 'on' : ''}`}
									// The box keeps its focus on a press; the click picks, so a scroll by touch never does.
									onMouseDown={(event) => event.preventDefault()}
									onClick={() => {
										slash.choose(entry);
										onPicked();
									}}
								>
									<b>/{entry.name}</b>
									<span>{entry.description}</span>
								</div>
							))}
						</div>
					)
				);
			})}
		</div>
	);
};

export const SlashSaid = ({ slash }: { slash: SlashCommands }) =>
	slash.line && (
		<div className={`os-slash-said ${slash.line.isError ? 'c-crit' : ''}`} role="status">
			<span>{slash.line.text}</span>
			{slash.line.offersRestart && (
				<button type="button" className="btn sm primary" onClick={slash.restart}>
					Restart crew's server
				</button>
			)}
			<button
				type="button"
				className="os-icon-btn sm"
				aria-label="Dismiss"
				onClick={slash.dismissLine}
			>
				✕
			</button>
		</div>
	);
