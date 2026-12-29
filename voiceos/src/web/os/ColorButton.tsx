// The color a session is told apart by in the sidebar, picked in its card's head: a few that go well
// with the page, any other from the browser's own picker, or none.
import { useCallback, useEffect, useRef, useState } from 'react';
import { COLOR_PRESETS } from '../../shared/colors.js';
import { useDismiss } from '../use-dismiss.js';
import { colorStyle } from './session-color.js';

interface CustomColorProps {
	color: string | null;
	isOn: boolean;
	onPick: (color: string) => void;
}

const FIRST_CUSTOM = '#7f8fa6';

const CustomColor = ({ color, isOn, onPick }: CustomColorProps) => {
	const inputRef = useRef<HTMLInputElement | null>(null);
	const pickNow = useRef(onPick);

	pickNow.current = onPick;

	// The browser's picker reports every step of a drag as `input` (React's onChange); `change` is the
	// color it was left on. A click outside can close the menu first: what was picked still counts.
	useEffect(() => {
		const input = inputRef.current;
		let picked: string | null = null;

		const hold = () => {
			picked = input?.value ?? null;
		};

		const send = () => {
			if (picked !== null) {
				pickNow.current(picked);
				picked = null;
			}
		};

		input?.addEventListener('input', hold);
		input?.addEventListener('change', send);

		return () => {
			input?.removeEventListener('input', hold);
			input?.removeEventListener('change', send);
			send();
		};
	}, []);

	return (
		<label className={`os-color-option ${isOn ? 'is-on' : ''}`}>
			<input ref={inputRef} type="color" defaultValue={color ?? FIRST_CUSTOM} />
			<span
				className={`os-swatch ${isOn ? '' : 'is-any'}`}
				style={colorStyle(isOn ? color : null)}
			/>
			Custom…
		</label>
	);
};

interface ColorButtonProps {
	color: string | null;
	// null: no color.
	onPick: (color: string | null) => void;
}

export const ColorButton = ({ color, onPick }: ColorButtonProps) => {
	const [isOpen, setIsOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const isPicked = useRef(false);
	const isCustom = color !== null && COLOR_PRESETS.every((preset) => preset.color !== color);
	// What had the keyboard goes with the menu: the button takes it back.
	const close = useCallback(() => {
		if (wrapRef.current?.contains(document.activeElement)) {
			buttonRef.current?.focus();
		}

		setIsOpen(false);
	}, []);

	useDismiss(isOpen, wrapRef, close);

	// One pick a menu: a color still held in the browser's picker never lands over the one clicked.
	const pick = (next: string | null) => {
		if (isPicked.current) {
			return;
		}

		isPicked.current = true;
		close();

		if (next !== color) {
			onPick(next);
		}
	};

	return (
		<div className="os-color" ref={wrapRef}>
			<button
				ref={buttonRef}
				type="button"
				className="os-pane-btn"
				aria-expanded={isOpen}
				title="Its color in the sidebar"
				onClick={() => {
					isPicked.current = false;
					setIsOpen(!isOpen);
				}}
			>
				<span className="os-swatch" style={colorStyle(color)} />
				Color
			</button>
			{isOpen && (
				<section className="os-color-menu" aria-label="Color">
					{COLOR_PRESETS.map((preset) => (
						<button
							key={preset.color}
							type="button"
							className="os-color-option"
							aria-pressed={preset.color === color}
							onClick={() => pick(preset.color)}
						>
							<span className="os-swatch" style={colorStyle(preset.color)} />
							{preset.name}
						</button>
					))}
					<CustomColor color={color} isOn={isCustom} onPick={pick} />
					<button
						type="button"
						className="os-color-option"
						aria-pressed={color === null}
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
