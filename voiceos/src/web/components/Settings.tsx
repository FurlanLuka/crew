// Chat's settings (the gear): one page with a side menu — your phone, the keys, Discord, the names
// you gave sessions, the machines, and whether crew opens into Chat.
import { type FormEvent, useEffect, useState } from 'react';
import { LOCAL_MACHINE } from '../../shared/machine-ref.js';
import type { MachineStatus, State } from '../../shared/protocol.js';
import { readAlwaysChat, writeAlwaysChat } from '../home/prefs.js';
import { type DiscordStatus, describeDiscordTarget, readDiscordView } from '../discord-status.js';
import {
	isKeyMissing,
	type KeyName,
	type KeyState,
	type KeyStatusRow,
	readOptionalKeyState,
} from '../keys.js';
import { IS_PHONE_LINK } from '../phone.js';
import { isOk, readCrewLine, runCrew, useCrew } from '../setup/api.js';
import type { Dispatch } from '../types.js';
import { RenameSession } from './RenameSession.js';
import { YourPhone } from './YourPhone.js';

interface SettingsProps {
	state: State;
	dispatch: Dispatch;
	onSetUpMachine: (machine: string) => void;
}

interface KeyInfo {
	name: KeyName;
	title: string;
	what: string;
	placeholder: string;
	// crew asks the service before it saves this key (CheckKey); the others are saved as given.
	isChecked: boolean;
}

const SONIOX_KEY: KeyInfo = {
	name: 'soniox',
	title: 'Soniox',
	what: 'dictation: your words, as text in the box',
	placeholder: 'Soniox API key',
	isChecked: true,
};

// Optional. Without the browser key the Voice OS tab shows only its key card; without the announce
// key it has no news; without the Anthropic key its news comes as plain lines.
const OPTIONAL_KEYS: KeyInfo[] = [
	{
		name: 'genui',
		title: 'generative-ui',
		what: 'the Voice OS tab: clicks and voice through its session server',
		placeholder: 'generative-ui browser key',
		isChecked: false,
	},
	{
		name: 'genui-announce',
		title: 'generative-ui announce',
		what: "the Voice OS tab's news about your sessions; never sent to the page",
		placeholder: 'generative-ui announce key',
		isChecked: false,
	},
	{
		name: 'anthropic',
		title: 'Anthropic',
		what: "words the Voice OS tab's news (Claude API); plain lines without it",
		placeholder: 'Anthropic API key',
		isChecked: true,
	},
];

// Where the generative-ui keys are made: an account there, and one key whose allowed origins list
// every address the page is opened from.
const GENUI_DASHBOARD = 'https://platform.voiceos.lukafurlan.com';

const MACHINE_WORDS: Record<MachineStatus, string> = {
	connecting: 'connecting',
	syncing: 'catching up',
	connected: 'connected',
	unreachable: 'not reachable',
	error: 'needs a fix',
};

interface KeyRowProps extends KeyInfo {
	keyState: KeyState;
	onSaved?: () => void;
}

const readKeyLine = (keyState: KeyState, what: string): string => {
	switch (keyState.kind) {
		case 'loading':
			return `reading crew's keys… · ${what}`;
		case 'error':
			return `couldn't read crew's keys: ${keyState.line}`;
		case 'missing':
			return `not set · ${what}`;
		default:
			return what;
	}
};

const KEY_DOTS: Record<KeyState['kind'], string> = {
	loading: 'run',
	error: 'ask',
	missing: 'ask',
	set: 'ok',
	unknown: 'ring',
};

const KEY_BUTTONS: Record<KeyState['kind'], string> = {
	loading: 'Add or replace',
	error: 'Add or replace',
	missing: 'Add',
	set: 'Replace',
	unknown: 'Add or replace',
};

const KeyRow = ({ name, title, what, placeholder, isChecked, keyState, onSaved }: KeyRowProps) => {
	const [value, setValue] = useState<string | null>(null);
	const [result, setResult] = useState<{ isOk: boolean; text: string } | null>(null);
	const [isBusy, setIsBusy] = useState(false);

	const save = async (event: FormEvent) => {
		event.preventDefault();

		if (!value?.trim()) {
			return;
		}

		setIsBusy(true);
		const reply = await runCrew(LOCAL_MACHINE, { type: 'keys_set', name, value: value.trim() });
		setIsBusy(false);
		setResult({
			isOk: isOk(reply),
			text: readCrewLine(reply) || (isOk(reply) ? 'Saved.' : 'Not saved.'),
		});

		if (isOk(reply)) {
			setValue(null);
			onSaved?.();
		}
	};

	const isBad = result !== null && !result.isOk;

	return (
		<div className="box-row key-row" data-key={name}>
			<span className={`dot ${isBad ? 'ask' : KEY_DOTS[keyState.kind]}`} />
			<span className="sub">
				<b>{title}</b>
				<span className={`m ${isBad || (!result && keyState.kind === 'error') ? 'c-crit' : ''}`}>
					{result?.text ?? readKeyLine(keyState, what)}
				</span>
				{value !== null && (
					<form className="key-form" onSubmit={save}>
						<input
							type="password"
							autoComplete="off"
							aria-label={`${title} key`}
							placeholder={placeholder}
							value={value}
							onChange={(event) => setValue(event.target.value)}
						/>
						<button type="submit" className="btn sm primary" disabled={isBusy}>
							{isBusy
								? isChecked
									? 'Checking…'
									: 'Saving…'
								: isChecked
									? 'Check and save'
									: 'Save'}
						</button>
						<button type="button" className="btn sm ghost" onClick={() => setValue(null)}>
							Cancel
						</button>
					</form>
				)}
			</span>
			{value === null && (
				<button type="button" className="btn sm" onClick={() => setValue('')}>
					{KEY_BUTTONS[keyState.kind]}
				</button>
			)}
		</div>
	);
};

// crew server discord channels --json: where a message can go.
interface DiscordChannelRow {
	id: string;
	name: string;
	kind: 'text' | 'voice';
	is_voice: boolean;
	is_current: boolean;
}

// The voice channel itself is chosen as "voice": its chat stays where messages go if it is renamed.
const VOICE_CHAT = 'voice';

// Where a session posts when the developer asks it to send something to Discord: a text channel
// picked here (crew server discord setup --text-channel), or the voice channel's own chat on a server
// that has one. A server set up with only text channels offers only those.
const MessagesChannel = ({ onChanged }: { onChanged: () => void }) => {
	const channels = useCrew<DiscordChannelRow[]>(LOCAL_MACHINE, { type: 'discord_channels' });
	const [line, setLine] = useState<string | null>(null);
	const [isSaving, setIsSaving] = useState(false);
	const rows = channels.data ?? [];
	const voice = rows.find((row) => row.is_voice);
	const current = rows.find((row) => row.is_current);
	const chosen =
		current && !current.is_voice ? current.id : voice ? VOICE_CHAT : (current?.id ?? '');

	const choose = async (channel: string) => {
		setIsSaving(true);
		const reply = await runCrew(LOCAL_MACHINE, { type: 'discord_text_channel', channel });
		setIsSaving(false);
		setLine(readCrewLine(reply) || (isOk(reply) ? 'Saved.' : 'Not saved.'));
		channels.refresh();
		onChanged();
	};

	return (
		<>
			<div className="box-row">
				{/* The row grid's dot column: no state here, so the words line up under the one above. */}
				<span aria-hidden="true" />
				<span className="sub">
					<b>Messages</b>
					<span className="m">
						where a session posts when you ask it to send something to Discord
					</span>
				</span>
				<span className="row-actions">
					<select
						className="sel"
						aria-label="Messages channel"
						value={chosen}
						disabled={rows.length === 0 || isSaving}
						onChange={(event) => void choose(event.target.value)}
					>
						{voice || rows.length === 0 ? (
							<option value={VOICE_CHAT}>
								{voice ? `${voice.name}'s chat` : "the voice channel's chat"}
							</option>
						) : null}
						{rows
							.filter((row) => row.kind === 'text')
							.map((row) => (
								<option key={row.id} value={row.id}>
									#{row.name}
								</option>
							))}
					</select>
				</span>
			</div>
			{line ? (
				<p className="vs-note">{line}</p>
			) : (
				channels.reply &&
				!isOk(channels.reply) && <p className="vs-note">{readCrewLine(channels.reply)}</p>
			)}
		</>
	);
};

const DiscordSection = () => {
	const status = useCrew<DiscordStatus>(LOCAL_MACHINE, { type: 'discord_status' });
	const view = readDiscordView(status);
	const [line, setLine] = useState<string | null>(null);
	const [isConfirming, setIsConfirming] = useState(false);
	const lead = (
		<p className="vs-lead">Sessions post messages and files to your Discord when you ask them.</p>
	);

	const turnOff = async () => {
		const reply = await runCrew(LOCAL_MACHINE, { type: 'discord_off' });
		setIsConfirming(false);
		setLine(readCrewLine(reply) || (isOk(reply) ? 'Discord turned off.' : 'Not turned off.'));
		status.refresh();
	};

	if (view.kind === 'loading' || view.kind === 'error') {
		return (
			<div className="vs-sec" id="vs-discord">
				<h2>Discord</h2>
				{lead}
				<div className="box">
					<div className="box-row">
						<span className={`dot ${view.kind === 'loading' ? 'run' : 'ask'}`} />
						<span className="sub">
							<b>{view.kind === 'loading' ? 'Checking' : "Couldn't read Discord's setup"}</b>
							<span className={`m ${view.kind === 'error' ? 'c-crit' : ''}`}>
								{view.kind === 'error' ? view.line : 'crew server discord status'}
							</span>
						</span>
						{view.kind === 'error' && (
							<span className="row-actions">
								<button type="button" className="btn sm" onClick={status.refresh}>
									Try again
								</button>
							</span>
						)}
					</div>
				</div>
			</div>
		);
	}

	if (view.kind === 'off') {
		return (
			<div className="vs-sec" id="vs-discord">
				<h2>Discord</h2>
				{lead}
				<div className="box">
					<div className="box-row">
						<span className="dot ring" />
						<span className="sub">
							<b>Not set up</b>
							<span className="m">crew server discord setup</span>
						</span>
					</div>
				</div>
				<p className="vs-note">
					Four steps: make a private server with a text channel (that is enough; no voice channel
					needed), create a bot in Discord's developer portal, invite it with View Channel, Send
					Messages and Attach Files, then run <code>crew server discord setup</code> in a terminal
					and paste its token.
				</p>
				{line && <p className="vs-note">{line}</p>}
			</div>
		);
	}

	return (
		<div className="vs-sec" id="vs-discord">
			<h2>Discord</h2>
			{lead}
			<div className="box">
				<div className="box-row">
					<span className="dot ok" />
					<span className="sub">
						<b>Set up</b>
						<span className="m">
							crew server discord send posts to {describeDiscordTarget(status.data)}
						</span>
					</span>
					<span className="row-actions">
						{isConfirming ? (
							<>
								<button type="button" className="btn sm danger" onClick={() => void turnOff()}>
									Turn off: the token is removed
								</button>
								<button
									type="button"
									className="btn sm ghost"
									onClick={() => setIsConfirming(false)}
								>
									Keep it
								</button>
							</>
						) : (
							<button type="button" className="btn sm danger" onClick={() => setIsConfirming(true)}>
								Turn off
							</button>
						)}
					</span>
				</div>
				<MessagesChannel onChanged={status.refresh} />
			</div>
			{line && <p className="vs-note">{line}</p>}
		</div>
	);
};

const NamesSection = ({ state, dispatch }: { state: State; dispatch: Dispatch }) => {
	const [renaming, setRenaming] = useState<string | null>(null);
	const names = Object.entries(state.names);

	return (
		<div className="vs-sec" id="vs-names">
			<h2>Names</h2>
			<p className="vs-lead">What you call a session. A name replaces the ref everywhere.</p>
			{names.length === 0 ? (
				<p className="vs-note">No names yet. Rename a session from its page.</p>
			) : (
				<div className="box">
					{names.map(([ref, name]) => (
						<div key={ref} className="box-row">
							<span className="dot" />
							<span className="sub">
								{renaming === ref ? (
									<RenameSession
										sessionRef={ref}
										current={name}
										dispatch={dispatch}
										onDone={() => setRenaming(null)}
									/>
								) : (
									<b>{name}</b>
								)}
								<span className="m">{ref}</span>
							</span>
							<span className="row-actions">
								<button type="button" className="btn sm" onClick={() => setRenaming(ref)}>
									Rename
								</button>
								<button
									type="button"
									className="btn sm ghost"
									onClick={() => dispatch({ type: 'rename_session', ref, name: '' })}
								>
									Clear
								</button>
							</span>
						</div>
					))}
				</div>
			)}
		</div>
	);
};

// The side menu: each entry scrolls to its section on the one page, so nothing is hidden behind it.
const SECTIONS = [
	{ id: 'vs-phone', title: 'Your phone' },
	{ id: 'vs-keys', title: 'Keys' },
	{ id: 'vs-discord', title: 'Discord' },
	{ id: 'vs-names', title: 'Names' },
	{ id: 'vs-machines', title: 'Machines' },
	{ id: 'vs-opening', title: 'Opening crew' },
] as const;

// The section the page was loaded on, read before anything else runs: the address loses its hash
// while Chat's view settles on the screen it names (each move replaces the address).
let openingSection =
	typeof location !== 'undefined' && location.pathname.endsWith('/settings')
		? location.hash.slice(1)
		: '';

export const Settings = ({ state, dispatch, onSetUpMachine }: SettingsProps) => {
	const [isAlwaysChat, setIsAlwaysChat] = useState(readAlwaysChat);
	const [shown, setShown] = useState<string>(SECTIONS[0].id);
	const keyRows = useCrew<KeyStatusRow[]>(LOCAL_MACHINE, { type: 'keys_status' });

	// The menu follows the page: the first section in the top band of the view is the current one.
	// An observer reports only sections that changed, so the visible set is kept here.
	useEffect(() => {
		const visible = new Set<string>();
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						visible.add(entry.target.id);
					} else {
						visible.delete(entry.target.id);
					}
				}

				const first = SECTIONS.find((section) => visible.has(section.id));

				if (first) {
					setShown(first.id);
				}
			},
			{ rootMargin: '0px 0px -70% 0px' },
		);

		for (const section of SECTIONS) {
			const element = document.getElementById(section.id);

			if (element) {
				observer.observe(element);
			}
		}

		return () => observer.disconnect();
	}, []);

	// An address naming a section (the Voice OS tab's "Open Settings → Keys" is #vs-keys) opens on it,
	// with focus there so the keyboard starts at that section too. Taken once, as the page loaded.
	useEffect(() => {
		const id = openingSection;
		openingSection = '';

		if (!SECTIONS.some((section) => section.id === id)) {
			return;
		}

		const element = document.getElementById(id);

		setShown(id);
		element?.scrollIntoView({ block: 'start' });
		element?.focus({ preventScroll: true });
	}, []);

	const goTo = (id: string) => {
		setShown(id);
		document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	};

	return (
		<section className="vo-view vs-page" aria-label="Chat settings">
			<nav className="vs-nav" aria-label="Settings sections">
				<h1>Settings</h1>
				{SECTIONS.map((section) => (
					<button
						key={section.id}
						type="button"
						aria-current={shown === section.id}
						onClick={() => goTo(section.id)}
					>
						{section.title}
					</button>
				))}
			</nav>
			<div className="vs-set">
				<YourPhone isPhoneLink={IS_PHONE_LINK} />
				<div className="vs-sec" id="vs-keys" tabIndex={-1}>
					<h2>Keys</h2>
					<p className="vs-lead">
						Kept on This Mac, readable by you only. crew checks the Soniox and Anthropic keys before
						saving them.
					</p>
					<div className="box">
						<KeyRow
							{...SONIOX_KEY}
							keyState={{ kind: isKeyMissing(state, 'soniox') ? 'missing' : 'set' }}
						/>
						{OPTIONAL_KEYS.map((key) => (
							<KeyRow
								key={key.name}
								{...key}
								keyState={readOptionalKeyState(keyRows, key.name)}
								onSaved={keyRows.refresh}
							/>
						))}
					</div>
					<p className="vs-note">
						The generative-ui keys come from{' '}
						<a href={GENUI_DASHBOARD} target="_blank" rel="noreferrer">
							{GENUI_DASHBOARD.replace('https://', '')}
						</a>
						: an account there, and a key that allows every address you open this page from (add
						your phone's Tailscale or proxy address to its allowed origins too).
					</p>
				</div>
				<DiscordSection />
				<NamesSection state={state} dispatch={dispatch} />
				<div className="vs-sec" id="vs-machines">
					<h2>Machines</h2>
					<p className="vs-lead">Where your sessions run. Added and configured in Set up.</p>
					<div className="box">
						<div className="box-row">
							<span className="dot ok" />
							<span className="sub">
								<b>This Mac</b>
								<span className="m">here · runs crew's server</span>
							</span>
							<span className="chip ok">main</span>
						</div>
						{Object.values(state.machines).map((machine) => (
							<div key={machine.id} className="box-row" data-machine={machine.id}>
								<span
									className={`dot ${machine.status === 'connected' ? 'ok' : machine.status === 'connecting' || machine.status === 'syncing' ? 'run' : 'ask'}`}
								/>
								<span className="sub">
									<b>{machine.name}</b>
									<span className="m">
										ssh {machine.host} · {MACHINE_WORDS[machine.status]}
										{machine.detail ? ` · ${machine.detail}` : ''}
									</span>
								</span>
								<span className="row-actions">
									<button
										type="button"
										className="btn"
										onClick={() =>
											dispatch({
												type: 'switch_view',
												view: { kind: 'activate', machine: machine.id },
											})
										}
									>
										Open
									</button>
									<button
										type="button"
										className="btn ghost"
										onClick={() => onSetUpMachine(machine.id)}
									>
										In Set up
									</button>
								</span>
							</div>
						))}
					</div>
				</div>
				<div className="vs-sec" id="vs-opening">
					<h2>Opening crew</h2>
					<label className="check-line">
						<input
							type="checkbox"
							checked={isAlwaysChat}
							onChange={(event) => {
								writeAlwaysChat(event.target.checked);
								setIsAlwaysChat(event.target.checked);
							}}
						/>
						Always open Chat (skip crew’s Home when crew opens)
					</label>
				</div>
			</div>
		</section>
	);
};
