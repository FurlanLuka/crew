// What every card of Chat can do: run an API action outside the session (the message
// box, a mode or a model: a refusal said as a toast), read the lists the whole tab shares, and act
// on its own pane — every move between cards is one of the pane's actions, run through the session.
import type { Args } from '../../shared/os-protocol.js';
import { createContext, useContext } from 'react';
import type {
	ApiAsk,
	ApiDenial,
	ApiMachine,
	ApiSessionSummary,
	ApiTask,
	ApiWorkstream,
} from '../../api/schema.js';
import type { ActResult } from './client.js';
import type { ApiRequest } from './adapt.js';
import type { VoiceKeyName } from '../../shared/voice-keys.js';
import type { Tone } from './look.js';

export interface Overview {
	sessions: ApiSessionSummary[];
	asks: ApiAsk[];
	denials: ApiDenial[];
	workstreams: ApiWorkstream[];
	tasks: ApiTask[];
	machines: ApiMachine[];
	// Every active session, in the order activated.
	active: string[];
	// Every list above has been read once, or refused.
	isLoaded: boolean;
	// The first list that could not be read, said in the big card.
	error: string | null;
}

export interface OsActions {
	// done: what a toast says once it was taken.
	act: (request: ApiRequest, done?: string) => Promise<ActResult>;
	toast: (text: string, tone?: Tone) => void;
	// No room for a card beside the big one: small-screen.ts, live.
	isSmall: boolean;
	// Which voice keys are set (shared/voice-keys.ts): asking for things needs all three, the mic
	// Soniox's alone. Everything else works without any.
	canTalk: boolean;
	canDictate: boolean;
	missingKeys: VoiceKeyName[];
	// A key was saved here: what the tab can do is read again.
	refreshKeys: () => void;
	// Signed in with a phone's own key: codes and phones are the Mac's.
	isPhoneKey: boolean;
	// Sets up a first project again, from its first step; null where that is never shown (a phone).
	startSetup: (() => void) | null;
	// The release crew's server runs; null: not read yet.
	serverVersion: string | null;
	// crew's server runs another build than this page: only a reload shows what is new.
	isOutdated: boolean;
}

// One pane's own: its actions (the same path a request in words takes), its close, and what sits
// beside it.
export interface PaneActions {
	// The pane's id on crew's server: a dictation names the pane it fills.
	id: string;
	tool: string;
	// What the pane says about itself (its describe()): the card's head reads it.
	title: string;
	subtitle: string;
	run: (actionId: string, args?: Args) => void;
	// Never waits for a report on its way, for a click the pane may not outlive.
	runNow: (actionId: string, args?: Args) => void;
	close: () => void;
	// The tool of the card beside this big one, and its close: its button shows pressed.
	side: string | null;
	// What that card is about: the row it belongs to shows pressed.
	sideArgs: Args;
	closeSide: () => void;
}

// The first project being set up (first-run/use-setup.ts), as the cards read it.
export interface SetupInfo {
	isOn: boolean;
	// Its session, once the setup ended there.
	readyRef: string | null;
	// The row's button that goes on, and the words that press it; null: nothing to press.
	next: SetupNext | null;
}

export interface SetupNext {
	label: string;
	words: string[];
	// What else said means it; null: nothing but its words.
	hint: string | null;
}

export const SetupContext = createContext<SetupInfo>({
	isOn: false,
	readyRef: null,
	next: null,
});
export const OverviewContext = createContext<Overview | null>(null);
export const OsActionsContext = createContext<OsActions | null>(null);
export const PaneContext = createContext<PaneActions | null>(null);

export const useOverview = (): Overview => {
	const overview = useContext(OverviewContext);

	if (!overview) {
		throw new Error('useOverview outside Chat');
	}

	return overview;
};

export const useOsActions = (): OsActions => {
	const actions = useContext(OsActionsContext);

	if (!actions) {
		throw new Error('useOsActions outside Chat');
	}

	return actions;
};

export const useSetupInfo = (): SetupInfo => useContext(SetupContext);

export const usePane = (): PaneActions => {
	const pane = useContext(PaneContext);

	if (!pane) {
		throw new Error('usePane outside a Chat pane');
	}

	return pane;
};
