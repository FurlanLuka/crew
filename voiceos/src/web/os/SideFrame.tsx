// The frame every side card shares: its head (a way back, its title, close) and body; on a phone a
// bottom card over a scrim, or the whole screen for a wide one (logs, a transcript).
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
} from 'react';
import { useOsActions, usePane } from './os-context.js';

// The big card's message box, with its voice button, chips and dictation line: what a bottom card
// stops above.
const BOX_SELECTOR = '.os-pane.is-main .os-composer-wrap';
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

const FOCUSABLE =
	'button:not([disabled]), [href], input, textarea, select, [tabindex]:not([tabindex="-1"])';

// A bottom card is modal on a phone: focus goes into it, Tab stays in it, and goes back to where it
// was when the card closes.
const useFocusTrap = (card: RefObject<HTMLElement | null>, isOn: boolean) => {
	useEffect(() => {
		if (!isOn) {
			return;
		}

		const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;

		card.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();

		return () => before?.focus();
	}, [card, isOn]);

	return (event: KeyboardEvent<HTMLElement>) => {
		if (!isOn || event.key !== 'Tab' || !card.current) {
			return;
		}

		const all = [...card.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
		const [first] = all;
		const last = all.at(-1);

		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last?.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first?.focus();
		}
	};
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
	const cardRef = useRef<HTMLElement>(null);

	useAboveBox(wrapRef, isPhone && !isFull);
	const trapTab = useFocusTrap(cardRef, isPhone);
	const card = (
		<aside
			ref={cardRef}
			className={`os-side ${isWide ? 'wide' : ''} ${isFull ? 'full' : ''}`}
			aria-label={label}
			onKeyDown={trapTab}
			{...(isPhone ? { role: 'dialog', 'aria-modal': true } : {})}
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
