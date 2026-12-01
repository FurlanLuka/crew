// The top bar's right-click menu (a long press on touch, the Menu key on a focused tab): a session
// tab's deactivate.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { State } from '../../shared/protocol.js';
import { readSessionLabel } from '../../shared/machines.js';
import { handleMenuKey, useClickOutside } from '../menu-keys.js';
import type { Dispatch } from '../types.js';
import { fitSpot, type Spot } from '../use-menu-press.js';

const MENU_STOPS = '[role="menuitem"]';
// .vo-barmenu's width.
const MENU_WIDTH = 260;

interface BarMenuProps {
	label: string;
	// Where Esc gives the focus back: the tab the menu came from.
	opener: Element | null;
	spot: Spot;
	onClose: () => void;
	children: ReactNode;
}

const BarMenu = ({ label, opener, spot, onClose, children }: BarMenuProps) => {
	const menuRef = useRef<HTMLDivElement | null>(null);

	useClickOutside(true, menuRef, onClose);

	useEffect(() => {
		menuRef.current?.querySelector<HTMLElement>(MENU_STOPS)?.focus();
	}, []);

	return (
		<div
			ref={menuRef}
			className="nm-menu vo-barmenu"
			role="menu"
			aria-label={label}
			style={{ left: fitSpot(spot, MENU_WIDTH, window.innerWidth).x, top: spot.y }}
			onKeyDown={(event) =>
				handleMenuKey(event, {
					stops: MENU_STOPS,
					onEscape: () => {
						onClose();

						if (opener instanceof HTMLElement) {
							opener.focus();
						}
					},
					onTab: onClose,
				})
			}
		>
			{children}
		</div>
	);
};

interface TabMenuProps {
	state: State;
	dispatch: Dispatch;
	sessionRef: string;
	spot: Spot;
	onClose: () => void;
}

export const TabMenu = ({ state, dispatch, sessionRef, spot, onClose }: TabMenuProps) => {
	// Read once, as the menu opens.
	const [opener] = useState(() => document.activeElement);

	return (
		<BarMenu
			label={readSessionLabel(state, sessionRef)}
			opener={opener}
			spot={spot}
			onClose={onClose}
		>
			<button
				type="button"
				role="menuitem"
				className="nm-item vo-danger"
				onClick={() => {
					onClose();
					dispatch({ type: 'deactivate', ref: sessionRef });
				}}
			>
				<span className="nm-text">Deactivate</span>
			</button>
		</BarMenu>
	);
};
