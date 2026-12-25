// What the voice keys allow, one reading for crew's server and the page: words written down need only
// Soniox (speech to text), a request said or typed needs all three.
export type VoiceKeyName = 'soniox' | 'jev' | 'anthropic';

export const canDictate = (missing: readonly VoiceKeyName[]): boolean =>
	!missing.includes('soniox');

export const canTalk = (missing: readonly VoiceKeyName[]): boolean => missing.length === 0;
