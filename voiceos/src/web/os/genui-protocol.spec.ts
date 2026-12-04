import { describe, expect, it } from 'bun:test';
import { PROTOCOL_VERSION } from '@furlanluka/gen-ui-workspace/protocol';

// The fake session server the UI tests run against (test/support/fake-genui.ts) is a hand copy of
// generative-ui's server at this protocol. A bump of the package fails here first: copy the server's
// new rules into the fake, then move this number.
describe('the generative-ui protocol', () => {
	it('is the version the fake session server copies', () => {
		expect(PROTOCOL_VERSION).toBe(3);
	});
});
