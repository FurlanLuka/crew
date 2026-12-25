// The three voice keys: what each is for, whether it is set, and the form that saves one. A key is
// typed into the page and goes to crew; it is never shown again.
import type { ReactNode } from 'react';
import type { VoiceKeyName } from '../../../shared/voice-keys.js';
import { KEY_INFO } from '../../key-info.js';
import { useKeySave } from '../../use-key-save.js';
import { useOsActions } from '../os-context.js';

const KEYS: { name: VoiceKeyName; does: string }[] = [
	{ name: 'soniox', does: 'Hears you and speaks. Enough by itself for dictation.' },
	{ name: 'jev', does: 'Picks what your words do.' },
	{ name: 'anthropic', does: 'Fills in names and answers, and writes the news.' },
];

const From = ({ name }: { name: VoiceKeyName }): ReactNode => {
	const { from, link } = KEY_INFO[name];

	return (
		<small className="c-dim">
			From{' '}
			{link ? (
				<a href={link} target="_blank" rel="noopener noreferrer">
					{from}
				</a>
			) : (
				from
			)}
			.
		</small>
	);
};

const KeyItem = ({ name, does }: { name: VoiceKeyName; does: string }) => {
	const { missingKeys, refreshKeys } = useOsActions();
	const { title, placeholder, isChecked } = KEY_INFO[name];
	const { value, setValue, result, isBusy, save } = useKeySave(name, refreshKeys);
	const isSet = !missingKeys.includes(name);
	const isBad = result !== null && !result.isOk;

	return (
		<div className={`os-item ${isBad ? 'bad' : ''}`} data-key={name}>
			<div className="os-row">
				<span className={`dot ${isSet ? 'good' : 'off'}`} />
				<b className="os-grow">{title}</b>
				{!isSet && <span className="tone-off">Not set</span>}
			</div>
			<small className="c-dim">{does}</small>
			{result && (
				<small className={isBad ? 'c-crit' : 'c-good'} role="status">
					{result.text}
				</small>
			)}
			{value === null ? (
				<div className="os-btns">
					<button type="button" className="btn sm" onClick={() => setValue('')}>
						{isSet ? 'Replace key' : 'Add key'}
					</button>
				</div>
			) : (
				<form className="os-form" onSubmit={save}>
					<label className="os-field">
						<span className="sr-only">{title} key</span>
						<input
							// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
							autoFocus
							type="password"
							autoComplete="off"
							placeholder={placeholder}
							value={value}
							onChange={(event) => setValue(event.target.value)}
						/>
					</label>
					<From name={name} />
					<div className="os-btns">
						<button
							type="submit"
							className="btn sm primary"
							disabled={isBusy || value.trim() === ''}
						>
							{isBusy ? (isChecked ? 'Checking…' : 'Saving…') : 'Save'}
						</button>
						<button type="button" className="btn sm ghost" onClick={() => setValue(null)}>
							Cancel
						</button>
					</div>
				</form>
			)}
		</div>
	);
};

export const VoiceSettings = () => (
	<>
		{KEYS.map((key) => (
			<KeyItem key={key.name} {...key} />
		))}
		<small className="c-dim os-foot-note">Keys stay on This Mac.</small>
	</>
);
