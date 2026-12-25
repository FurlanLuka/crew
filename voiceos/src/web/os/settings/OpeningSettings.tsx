// What crew opens on, kept in this browser.
import { OPENINGS, type OpeningPage } from '../../home/prefs.js';
import { chooseOpening, useOpening } from './opening-choice.js';
import { OPENING_NAMES } from './sections.js';

const OPENING_SUBS: Record<OpeningPage, string> = {
	home: 'Pick where to go each time',
	os: 'Straight to your sessions',
	chat: 'Straight to Chat',
};

export const OpeningSettings = () => {
	const opening = useOpening();

	return (
		<div className="os-choices" role="radiogroup" aria-label="Opening crew">
			{OPENINGS.map((each) => (
				<label key={each} className="os-row-btn">
					<input
						type="radio"
						name="os-opening"
						className="sr-only"
						checked={opening === each}
						onChange={() => chooseOpening(each)}
					/>
					<span className="os-row-text">
						<b>{OPENING_NAMES[each]}</b>
						<small>{OPENING_SUBS[each]}</small>
					</span>
					{opening === each && <span aria-hidden="true">✓</span>}
				</label>
			))}
		</div>
	);
};
