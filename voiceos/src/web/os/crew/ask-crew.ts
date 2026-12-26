// Asking the Crew session for something from another card: a sentence to finish goes into its box,
// a whole request is sent. Either way its card opens, so what comes back is on screen.
import { useEffect, useRef, useState } from 'react';
import { LOCAL_MACHINE, SETUP_REF } from '../../../shared/machine-ref.js';
import { sendRequest } from '../adapt.js';
import { fillBox, hasBox, keepWords } from '../composer.js';
import { useOsActions, usePane } from '../os-context.js';

// The action that opens the Crew session, on every card that asks it for something.
export const OPEN_CREW = 'crew';

// "on Build box", so words about another machine never land on this one.
export const describeWhere = (machine: string, title: string): string =>
	machine === LOCAL_MACHINE ? '' : ` on ${title}`;

interface FixRequestParams {
	ref: string;
	machine: string;
	machineTitle: string;
	// What is wrong, as the card says it.
	headline: string;
}

// A headline inside a sentence that goes on.
const withoutEnd = (headline: string): string => headline.replace(/[.\s]+$/, '');

export const describeFixRequest = ({
	ref,
	machine,
	machineTitle,
	headline,
}: FixRequestParams): string =>
	`In ${ref}${describeWhere(machine, machineTitle)}: ${withoutEnd(headline)}. Fix it.`;

// A repo's failed check, from its card.
export const describeRepoFix = ({
	ref,
	machine,
	machineTitle,
	headline,
}: FixRequestParams): string =>
	`Fix ${ref}${describeWhere(machine, machineTitle)}, its check failed: ${withoutEnd(headline)}.`;

// A repo just added: what "set up" means for it.
export const describeRepoSetUp = ({
	ref,
	machine,
	machineTitle,
}: Omit<FixRequestParams, 'headline'>): string =>
	`Set up ${ref}${describeWhere(machine, machineTitle)}: work out how it installs and its dev servers, record them, and check it.`;

// Long enough that a double click, or a tap repeated because nothing seemed to happen, asks once.
const ASKED_MS = 6_000;

export interface AskCrew {
	// Left in the box, to finish and send.
	fill: (words: string) => void;
	send: (words: string) => Promise<void>;
	// A request went just now: its button waits.
	isAsked: boolean;
}

export const useAskCrew = (): AskCrew => {
	const { act, isSmall } = useOsActions();
	const { run } = usePane();
	const [isAsked, setIsAsked] = useState(false);
	// Read synchronously: two clicks in one frame see the first before React renders it.
	const isHeld = useRef(false);

	const release = () => {
		isHeld.current = false;
		setIsAsked(false);
	};

	useEffect(() => {
		if (!isAsked) {
			return;
		}

		const timer = setTimeout(release, ASKED_MS);

		return () => clearTimeout(timer);
	}, [isAsked]);

	// Its box on screen is its card in play: opening it again would close the card beside.
	const open = () => {
		if (!hasBox(SETUP_REF)) {
			run(OPEN_CREW);
		}
	};

	return {
		fill: (words) => {
			// A phone's keyboard would cover a card that just opened; with the box on screen it is asked for.
			fillBox(SETUP_REF, words, !isSmall || hasBox(SETUP_REF));
			open();
		},
		isAsked,
		send: async (words) => {
			if (isHeld.current) {
				return;
			}

			isHeld.current = true;
			setIsAsked(true);
			const result = await act(sendRequest(SETUP_REF, words));

			// Refused (it waits on an answer first): the words are kept, not lost.
			if (!result.ok) {
				keepWords(SETUP_REF, words);
				release();
			}

			open();
		},
	};
};
