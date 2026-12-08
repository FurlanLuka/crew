// What every card of the Voice OS tab can do: run an API action outside generative-ui (the message
// box, a mode or a model: a refusal said as a toast), read the lists the whole tab shares, and act
// on its own pane — every move between cards is one of the pane's actions, run through generative-ui.
import type { Args } from '@furlanluka/gen-ui-workspace/protocol';
import { createContext, useContext } from 'react';
import type {
	ApiAsk,
	ApiDenial,
	ApiGroup,
	ApiMachine,
	ApiSessionSummary,
	ApiTask,
	ApiWorkstream,
} from '../../api/schema.js';
import type { ActResult } from './client.js';
import type { ApiRequest } from './adapt.js';
import type { Tone } from './look.js';

export interface Overview {
	sessions: ApiSessionSummary[];
	asks: ApiAsk[];
	denials: ApiDenial[];
	workstreams: ApiWorkstream[];
	tasks: ApiTask[];
	machines: ApiMachine[];
	// Chat's groups, in the bar's order, and every active session in the developer's order.
	groups: ApiGroup[];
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
	isPhone: boolean;
}

// One pane's own: its actions (the same path a request in words takes), its close, and what sits
// beside it.
export interface PaneActions {
	// The pane's id on the session server: a dictation names the pane it fills.
	id: string;
	tool: string;
	// What the pane says about itself (its describe()): the card's head reads it.
	title: string;
	subtitle: string;
	run: (actionId: string, args?: Args) => void;
	close: () => void;
	// The tool of the card beside this big one, and its close: its button shows pressed.
	side: string | null;
	closeSide: () => void;
}

export const OverviewContext = createContext<Overview | null>(null);
export const OsActionsContext = createContext<OsActions | null>(null);
export const PaneContext = createContext<PaneActions | null>(null);

export const useOverview = (): Overview => {
	const overview = useContext(OverviewContext);

	if (!overview) {
		throw new Error('useOverview outside the Voice OS tab');
	}

	return overview;
};

export const useOsActions = (): OsActions => {
	const actions = useContext(OsActionsContext);

	if (!actions) {
		throw new Error('useOsActions outside the Voice OS tab');
	}

	return actions;
};

export const usePane = (): PaneActions => {
	const pane = useContext(PaneContext);

	if (!pane) {
		throw new Error('usePane outside a Voice OS pane');
	}

	return pane;
};
