// The frame every side card shares: its head (a way back, its title, close) and body; on a phone a
// bottom card over a scrim, or the whole screen for a wide one (logs, a transcript).
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from 'react';
import { useOsActions, usePane } from './os-context.js';

// The big card's message box, with its voice button: what a bottom card stops above.
const BOX_SELECTOR = '.os-pane.is-main .os-composer';
const GAP_PX = 8;

// A bottom card ends above the message box, so voice can still be turned off with a card up.
const useAboveBox = (wrap: RefObject<HTMLDivElement | null>, isOn: boolean) => {
	useLayoutEffect(() => {
		const element = wrap.current;
		const box = document.querySelector(BOX_SELECTOR);

		if (!isOn || !element || !box) {
			return;
		}

		const fit = () => {
			const frame = (element.offsetParent ?? document.body).getBoundingClientRect();

			element.style.bottom = `${Math.max(0, frame.bottom - box.getBoundingClientRect().top + GAP_PX)}px`;
			element.dataset.above = 'box';
		};
		const observer = new ResizeObserver(fit);

		fit();
		observer.observe(box);
		window.addEventListener('resize', fit);

		return () => {
			observer.disconnect();
			window.removeEventListener('resize', fit);
		};
	}, [wrap, isOn]);
};

export interface SideFrameProps {
	label: string;
	// Left out: what the pane says about itself (its describe()).
	title?: ReactNode;
	sub?: string;
	back?: { label: string; go: () => void };
	isWide?: boolean;
	children: ReactNode;
	foot?: ReactNode;
}

export const SideFrame = ({
	label,
	title,
	sub,
	back,
	isWide = false,
	children,
	foot,
}: SideFrameProps) => {
	const { isPhone } = useOsActions();
	const pane = usePane();
	const { close } = pane;
	const shownTitle = title ?? pane.title;
	const shownSub = sub ?? pane.subtitle;
	const isFull = isPhone && isWide;
	const wrapRef = useRef<HTMLDivElement>(null);

	useAboveBox(wrapRef, isPhone && !isFull);
	const card = (
		<aside
			className={`os-side ${isWide ? 'wide' : ''} ${isFull ? 'full' : ''}`}
			aria-label={label}
			{...(isPhone ? { role: 'dialog' } : {})}
		>
			{isPhone && !isFull && <span className="os-grabber" aria-hidden="true" />}
			<div className="os-card-head">
				<div className="os-head-text">
					{back && (
						<button type="button" className="btn ghost sm os-parent" onClick={back.go}>
							← {back.label}
						</button>
					)}
					<h3>{shownTitle}</h3>
					<p className="os-sub">{shownSub}</p>
				</div>
				<button
					type="button"
					className="btn ghost sm"
					aria-label={`Close ${label}`}
					onClick={close}
				>
					✕
				</button>
			</div>
			<div className="os-side-body">{children}</div>
			{foot && <div className="os-side-foot">{foot}</div>}
		</aside>
	);

	if (!isPhone || isFull) {
		return card;
	}

	return (
		<div className="os-sheet-wrap" ref={wrapRef}>
			<button type="button" className="os-scrim" aria-label={`Close ${label}`} onClick={close} />
			{card}
		</div>
	);
};
