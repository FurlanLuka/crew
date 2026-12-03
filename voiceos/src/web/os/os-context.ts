// What every card of the Voice OS tab can do: move the big card, open a side card, run an API
// action (a refusal said as a toast), and read the lists the whole tab shares.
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
import type { Tone } from './look.js';
import type { Screen, Side } from './nav.js';

export interface Overview {
	sessions: ApiSessionSummary[];
	asks: ApiAsk[];
	denials: ApiDenial[];
	workstreams: ApiWorkstream[];
	tasks: ApiTask[];
	machines: ApiMachine[];
	// Every list above has been read once, or refused.
	isLoaded: boolean;
	// The first list that could not be read, said in the big card.
	error: string | null;
}

export interface OsActions {
	open: (screen: Screen, side?: Side) => void;
	toggleSide: (side: Side) => void;
	setSide: (side: Side | null) => void;
	// done: what a toast says once it was taken.
	act: (request: ApiRequest, done?: string) => Promise<ActResult>;
	toast: (text: string, tone?: Tone) => void;
	// The side card open now: its button shows pressed.
	side: Side | null;
	isPhone: boolean;
}

export const OverviewContext = createContext<Overview | null>(null);
export const OsActionsContext = createContext<OsActions | null>(null);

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
