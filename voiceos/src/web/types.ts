import type { Action, PageAction } from '../shared/protocol.js';

// PageAction: what the page may send over its socket; Chat's cards take any action (os/tools/dispatch.ts).
export type Dispatch<A extends Action = PageAction> = (action: A) => void;
