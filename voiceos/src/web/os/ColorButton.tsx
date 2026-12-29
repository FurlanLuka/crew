// The color a session is told apart by in the sidebar, picked in its card's head: a few that go well
// with the page, any other from the browser's own picker, or none.
import { useCallback, useRef, useState } from 'react';
import { COLOR_PRESETS } from '../../shared/colors.js';
import { type DismissedBy, useDismiss } from '../use-dismiss.js';
import { colorStyle } from './session-color.js';

const FIRST_CUSTOM = '#7f8fa6';

interface ColorButtonProps {
	color: string | null;
	// null: no color.
	onPick: (color: string | null) => void;
}

export const ColorButton = ({ color, onPick }: ColorButtonProps) => {
	const [isOpen, setIsOpen] = useState(false);
	// What the browser's picker was moved to, shown and not saved yet. Browsers disagree on when a pick is
	// over (Safari says so at every step), so the menu asks: "Use this color", or leaving the menu.
	const [held, setHeld] = useState<string | null>(null);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const start = color ?? FIRST_CUSTOM;
	const shown = held ?? color;
	const isCustom = shown !== null && COLOR_PRESETS.every((preset) => preset.color !== shown);

	const pick = useCallback(
		(next: string | null) => {
			// What had the keyboard goes with the menu: the button takes it back.
			if (wrapRef.current?.contains(document.activeElement)) {
				buttonRef.current?.focus();
			}

			setIsOpen(false);
			setHeld(null);

			if (next !== color) {
				onPick(next);
			}
		},
		[color, onPick],
	);

	const leave = useCallback(
		(by: DismissedBy) => pick(by === 'escape' ? color : (held ?? color)),
		[pick, held, color],
	);

	useDismiss(isOpen, wrapRef, leave);

	return (
		<div className="os-color" ref={wrapRef}>
			<button
				ref={buttonRef}
				type="button"
				className="os-pane-btn"
				aria-expanded={isOpen}
				title="Its color in the sidebar"
				onClick={() => (isOpen ? leave('outside') : setIsOpen(true))}
			>
				<span className="os-swatch" style={colorStyle(shown)} />
				Color
			</button>
			{isOpen && (
				<section className="os-color-menu" aria-label="Color">
					{COLOR_PRESETS.map((preset) => (
						<button
							key={preset.color}
							type="button"
							className="os-color-option"
							aria-pressed={preset.color === shown}
							onClick={() => pick(preset.color)}
						>
							<span className="os-swatch" style={colorStyle(preset.color)} />
							{preset.name}
						</button>
					))}
					<label className={`os-color-option ${isCustom ? 'is-on' : ''}`}>
						<input
							type="color"
							value={shown ?? FIRST_CUSTOM}
							// Moved back to where it stood (as a cancelled picker is): nothing was picked.
							onChange={({ target }) => setHeld(target.value === start ? null : target.value)}
						/>
						<span
							className={`os-swatch ${isCustom ? '' : 'is-any'}`}
							style={colorStyle(isCustom ? shown : null)}
						/>
						Custom…
					</label>
					{held !== null && (
						<button type="button" className="os-color-use" onClick={() => pick(held)}>
							Use this color
						</button>
					)}
					<button
						type="button"
						className="os-color-option"
						aria-pressed={shown === null}
						onClick={() => pick(null)}
					>
						<span className="os-swatch is-none" />
						No color
					</button>
				</section>
			)}
		</div>
	);
};
