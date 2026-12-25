/** What the voice and the typed replies are told about the product they live in. */
export interface AssistantCopy {
	product: string;
	/** Appended after the generic rules; empty adds nothing */
	instructions?: string;
}

export const ASSISTANT: AssistantCopy = { product: 'a web app' };
