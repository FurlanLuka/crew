// The generative-ui define functions with the tab's API fixed once: every tool calls the chat API
// through the tab's own client (os/client.ts), with the page's own sign-in.
import { toolKit } from '@furlanluka/gen-ui-react/tool-kit';
import type { OsClient } from '../client.js';

export const { defineTool, defineCollection, defineMutation } = toolKit<OsClient>();
