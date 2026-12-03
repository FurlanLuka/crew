// The frame every side card shares: its head (a way back, its title, close) and body; on a phone a
// bottom card over a scrim, or the whole screen for a wide one (logs, a transcript).
import type { ReactNode } from 'react';
import { useOsActions } from './os-context.js';

export interface SideFrameProps {
	label: string;
	title: ReactNode;
	sub: string;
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
	const { setSide, isPhone } = useOsActions();
	const isFull = isPhone && isWide;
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
					<h3>{title}</h3>
					<p className="os-sub">{sub}</p>
				</div>
				<button
					type="button"
					className="btn ghost sm"
					aria-label={`Close ${label}`}
					onClick={() => setSide(null)}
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
		<div className="os-sheet-wrap">
			<button
				type="button"
				className="os-scrim"
				aria-label={`Close ${label}`}
				onClick={() => setSide(null)}
			/>
			{card}
		</div>
	);
};
