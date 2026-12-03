// The big card: a session or a task (SessionCard), or a list opened as its own card.
import { ListCard } from './ListCard.js';
import { type Screen, screenId } from './nav.js';
import { SessionCard } from './SessionCard.js';

interface MainCardProps {
	screen: Screen | null;
	// What could not be read while nothing is open yet.
	error: string | null;
}

export const MainCard = ({ screen, error }: MainCardProps) => {
	if (!screen) {
		return error ? (
			<section className="os-card os-main" aria-label="Not read">
				<div className="os-empty c-crit" role="alert">
					{error}
				</div>
			</section>
		) : (
			<section className="os-card os-main" aria-label="Loading" aria-busy="true">
				<div className="os-empty">Loading…</div>
			</section>
		);
	}

	// Keyed by the screen: a new one enters as a new card, with nothing of the last one's local state.
	return screen.kind === 'list' ? (
		<ListCard key={screenId(screen)} list={screen.list} />
	) : (
		<SessionCard key={screenId(screen)} sessionRef={screen.ref} />
	);
};
