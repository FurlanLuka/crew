// News on screen: its toast, and the short-lived "open it" that shows its target.
import { createLogger } from '../../log.js';
import type { Announcement } from '../../shared/os-protocol.js';
import { ANNOUNCED_OPEN_LABEL, announcedActionOf } from './announced-offer.js';
import type { SessionCore } from './core.js';
import { execute } from './execute.js';
import { type Outcome, refused, SPOKEN } from './outcome.js';

const log = createLogger('os');

/** A target it can open becomes a short-lived root action, so "open it" right after is just another choice. */
export const showAnnouncement = (core: SessionCore, announcement: Announcement): void => {
	const { open } = announcement;
	const targetKind = open ? core.kindOf(open.tool) : null;

	if (open && targetKind !== 'view') {
		log.warn('announcement target is not a view here', { tool: open.tool });
	}

	const wasOffering = core.announced.isOffered;
	const offer = announcedActionOf({
		announcement,
		targetKind,
		// The producer's id can hold anything; Jev's choice keys stay plain
		actionId: `announced-${core.newId('n')}`,
		now: core.clock.now(),
	});

	core.announced.offer(offer);
	core.emit({
		type: 'announce',
		id: announcement.id,
		text: announcement.text,
		priority: announcement.priority,
		openLabel: offer ? ANNOUNCED_OPEN_LABEL : null,
	});

	// A new target replaces the last one's chip; news without one clears it
	if (offer || wasOffering) {
		core.push(null);
	}
};

/** That announcement's target, or a refusal once newer news or time replaced it. */
export const openAnnounced = async (
	core: SessionCore,
	announcementId: string,
	turnId: string,
): Promise<Outcome> => {
	const announced = core.announced.find(announcementId);

	if (!announced) {
		log.info('announcement open refused: stale', { announcementId, turnId });
		core.push(turnId);

		return refused('STALE_ACTION', SPOKEN.staleNews);
	}

	// Like any other click, it drops a waiting confirmation out loud ("Okay, I won't …"), never silently
	return execute(core, {
		action: announced.action,
		paneId: null,
		resultId: null,
		args: announced.action.args,
		turnId,
		source: 'click',
	});
};
