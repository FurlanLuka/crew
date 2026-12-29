// The frame every side card shares: its head (a way back, its title, close) and body; on a small
// screen a bottom card over a scrim, or the whole screen for a wide one (logs, a transcript). One tree
// at every size, so a resized window keeps what a card holds (words half typed, a code on screen).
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
			element.style.bottom = '';
			delete element.dataset.above;
		};
	}, [wrap, isOn]);
};

const FOCUSABLE =
	'button:not([disabled]), [href], input, textarea, select, [tabindex]:not([tabindex="-1"])';

// A bottom card is modal: focus goes into it as it opens, Tab stays in it, and focus goes back to
// where it was when the card closes. One that only became a bottom card (a window made narrow) leaves
// focus where it is: the developer may be typing.
const useFocusTrap = (card: RefObject<HTMLElement | null>, isOn: boolean) => {
	const opensModal = useRef(isOn);

	useEffect(() => {
		if (!opensModal.current) {
			return;
		}

		const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;

		card.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();

		return () => before?.focus();
	}, [card]);

	return (event: KeyboardEvent<HTMLElement>) => {
		if (!isOn || event.key !== 'Tab' || !card.current) {
			return;
		}

		// Only what is on screen: a closed fold and a part put aside hold controls too.
		const all = [...card.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((each) =>
			each.checkVisibility(),
		);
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
	headAction?: ReactNode;
	isWide?: boolean;
	children: ReactNode;
	foot?: ReactNode;
}

export const SideFrame = ({
	label,
	title,
	sub,
	back,
	headAction,
	isWide = false,
	children,
	foot,
}: SideFrameProps) => {
	const { isSmall } = useOsActions();
	const pane = usePane();
	const { close } = pane;
	const shownTitle = title ?? pane.title;
	const shownSub = sub ?? pane.subtitle;
	const isFull = isSmall && isWide;
	const wrapRef = useRef<HTMLDivElement>(null);
	const cardRef = useRef<HTMLElement>(null);

	useAboveBox(wrapRef, isSmall && !isFull);
	const trapTab = useFocusTrap(cardRef, isSmall);
	const isSheet = isSmall && !isFull;

	return (
		<div className="os-sheet-wrap" ref={wrapRef}>
			{isSheet && (
				<button type="button" className="os-scrim" aria-label={`Close ${label}`} onClick={close} />
			)}
			<aside
				ref={cardRef}
				className={`os-side ${isWide ? 'wide' : ''} ${isFull ? 'full' : ''}`}
				aria-label={label}
				onKeyDown={trapTab}
				{...(isSmall ? { role: 'dialog', 'aria-modal': true } : {})}
			>
				{isSheet && <span className="os-grabber" aria-hidden="true" />}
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
					{headAction && <div className="os-side-action">{headAction}</div>}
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
		</div>
	);
};
