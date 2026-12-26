import { describe, expect, it } from 'bun:test';
import { ANNOUNCED_OPEN_MS, AnnouncedOffer, announcedActionOf } from './announced-offer.js';
import { fakeClock } from '../test-support.js';

const news = { id: 'a1', text: 'Deploy (prod) finished', priority: 'normal' as const };
const withTarget = { ...news, open: { tool: 'task-detail', args: { id: 'checkout' } } };

describe('announcedActionOf', () => {
	it.each([
		['no target', news, 'view', false],
		['a target that is a view here', withTarget, 'view', true],
		['a target that is a mutation here', withTarget, 'mutation', false],
		['a target the browser does not have', withTarget, null, false],
	] as const)('%s → offered: %p', (_name, announcement, targetKind, offered) => {
		const offer = announcedActionOf({ announcement, targetKind, actionId: 'announced-n1', now: 0 });

		expect(offer !== null).toBe(offered);
	});

	it('an offer → a root action that opens the target as a new group, fresh for a minute, without parentheses from the news', () => {
		const offer = announcedActionOf({
			announcement: withTarget,
			targetKind: 'view',
			actionId: 'announced-n1',
			now: 1000,
		});

		expect(offer).toMatchObject({
			announcementId: 'a1',
			until: 1000 + ANNOUNCED_OPEN_MS,
			action: {
				id: 'announced-n1',
				tool: 'task-detail',
				placement: 'new',
				args: { id: 'checkout' },
			},
		});
		expect(offer?.action.label).toEndWith('(just announced: Deploy prod finished)');
	});
});

describe('AnnouncedOffer', () => {
	const offerAt = (now: number, actionId = 'announced-n1') =>
		announcedActionOf({ announcement: withTarget, targetKind: 'view', actionId, now });

	it('fresh → its action and its announcement; past a minute → neither', () => {
		const clock = fakeClock(0);
		const offer = new AnnouncedOffer({ clock, onExpire: () => undefined });
		offer.offer(offerAt(0));

		const fresh = [offer.action?.id, offer.find('a1')?.announcementId];
		clock.advance(ANNOUNCED_OPEN_MS);

		expect(fresh).toEqual(['announced-n1', 'a1']);
		expect([offer.action, offer.find('a1')]).toEqual([null, null]);
		offer.dispose();
	});

	it('take → used once; another action id leaves it on offer', () => {
		const offer = new AnnouncedOffer({ clock: fakeClock(0), onExpire: () => undefined });
		offer.offer(offerAt(0));

		offer.take('something-else');
		const kept = offer.isOffered;
		offer.take('announced-n1');

		expect(kept).toBe(true);
		expect(offer.isOffered).toBe(false);
	});

	it('expire for an older offer → false, the newer one stays', () => {
		const offer = new AnnouncedOffer({ clock: fakeClock(0), onExpire: () => undefined });
		const older = offerAt(0, 'announced-n1');
		offer.offer(older);
		offer.offer(offerAt(0, 'announced-n2'));

		expect(older && offer.expire(older.action)).toBe(false);
		expect(offer.action?.id).toBe('announced-n2');
		offer.dispose();
	});

	it('its time runs out → the owner is told which action expired', () => {
		const expired: string[] = [];
		const clock = fakeClock(0);
		const offer = new AnnouncedOffer({
			clock,
			onExpire: (action) => expired.push(action.id),
		});
		const short = offerAt(0);

		offer.offer(short && { ...short, until: 5 });
		clock.advance(5);

		expect(expired).toEqual(['announced-n1']);
	});

	it('disposed → nothing on offer and the timer never fires', () => {
		const expired: string[] = [];
		const clock = fakeClock(0);
		const offer = new AnnouncedOffer({ clock, onExpire: (a) => expired.push(a.id) });
		const short = offerAt(0);
		offer.offer(short && { ...short, until: 5 });

		offer.dispose();
		clock.advance(20);

		expect(offer.isOffered).toBe(false);
		expect(expired).toEqual([]);
	});
});
