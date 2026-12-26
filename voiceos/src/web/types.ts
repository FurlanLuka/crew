import type { Action, PageAction } from '../shared/protocol.js';

// PageAction: what a session's own controls ask for; a card may take any action (os/tools/dispatch.ts).
export type Dispatch<A extends Action = PageAction> = (action: A) => void;
