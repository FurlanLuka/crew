// The session's permission mode, left of the box: tap it, pick another. The state says the mode;
// the chip follows it, so a pick shows once the server has taken it.
import { useCallback, useRef, useState } from 'react';
import { useDismiss } from '../use-dismiss.js';
import { MODE_LABELS } from '../../shared/modes.js';
import { SESSION_MODES, type SessionMode } from '../../shared/protocol.js';

export const MODE_HINTS: Record<SessionMode, string> = {
	auto: "Claude Code's classifier decides",
	plan: 'It plans and changes nothing',
	ask: 'Every permission comes to you',
	skip: 'It runs everything, nothing checked',
};

// Short on the chip; the menu says the full name.
export const CHIP_LABELS: Record<SessionMode, string> = { ...MODE_LABELS, skip: 'Skip' };

interface ModeChipProps {
	mode: SessionMode;
	// A setup session keeps Auto: no chip.
	canChoose: boolean;
	onPick: (mode: SessionMode) => void;
}

export const ModeChip = ({ mode, canChoose, onPick }: ModeChipProps) => {
	const [isOpen, setIsOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const closeMenu = useCallback(() => setIsOpen(false), []);

	useDismiss(isOpen, wrapRef, closeMenu);

	if (!canChoose) {
		return null;
	}

	const pick = (next: SessionMode) => {
		setIsOpen(false);

		if (next !== mode) {
			onPick(next);
		}
	};

	return (
		<div className="perm-wrap" ref={wrapRef}>
			<button
				type="button"
				className={`perm-chip ${mode}`}
				aria-haspopup="menu"
				aria-expanded={isOpen}
				aria-label={`Permission mode: ${MODE_LABELS[mode]}`}
				title={`Permission mode: ${MODE_LABELS[mode]}`}
				onClick={() => setIsOpen((open) => !open)}
			>
				{CHIP_LABELS[mode]}
			</button>
			{isOpen ? (
				<div className="perm-menu" role="menu">
					{SESSION_MODES.map((option) => (
						<button
							key={option}
							type="button"
							role="menuitemradio"
							aria-checked={option === mode}
							className={`perm-option ${option} ${option === mode ? 'on' : ''}`}
							onClick={() => pick(option)}
						>
							<span className="name">{MODE_LABELS[option]}</span>
							<span className="hint">{MODE_HINTS[option]}</span>
						</button>
					))}
				</div>
			) : null}
		</div>
	);
};
