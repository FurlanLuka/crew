// What the tab shows until it has all three of its keys: each one missing, what it does there, where it
// comes from and the command that sets it.
import { countOf } from '../count.js';
import type { KeyName } from '../keys.js';
import { KEY_INFO } from '../key-info.js';
import { Card } from '../components/Card.js';
import { KEYS_SETTINGS_PATH } from './nav.js';

export const titleOfMissing = (missing: KeyName[]): string => {
	const [only] = missing;

	return missing.length === 1 && only
		? `Voice OS needs its ${KEY_INFO[only].title} key`
		: `Voice OS needs ${countOf(missing.length, 'key')}`;
};

export const MissingKeysCard = ({ missing }: { missing: KeyName[] }) => (
	<div className="os-nokey">
		<Card title={titleOfMissing(missing)}>
			{missing.map((name) => (
				<div key={name} data-key={name}>
					<p>
						<strong>{KEY_INFO[name].title}</strong>: {KEY_INFO[name].forTab}. It comes from{' '}
						{KEY_INFO[name].link ? (
							<a href={KEY_INFO[name].link} target="_blank" rel="noreferrer">
								{KEY_INFO[name].from}
							</a>
						) : (
							KEY_INFO[name].from
						)}
						.
					</p>
					<pre>
						<code>pbpaste | crew server keys set {name}</code>
					</pre>
				</div>
			))}
			<p>
				<button
					type="button"
					className="btn primary"
					onClick={() => location.assign(KEYS_SETTINGS_PATH)}
				>
					Open Settings → Keys
				</button>
			</p>
			<p className="c-dim">
				Each service bills your own key; Soniox bills the time voice is on. The tab picks a key up
				when you come back to it. Chat works without these.
			</p>
		</Card>
	</div>
);
