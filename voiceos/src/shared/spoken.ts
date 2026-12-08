// One table for spoken numbers, so names typed or dictated as "work one" match wrk1.
export const NUMBER_WORDS = [
	'zero',
	'one',
	'two',
	'three',
	'four',
	'five',
	'six',
	'seven',
	'eight',
	'nine',
	'ten',
] as const;

export const toSpokenPart = (part: string): string => {
	// "wrk1" → "work 1": how speech-to-text's context terms say a name.
	return part.replace(/^wrk(\d+)$/, 'work $1').replace(/-/g, ' ');
};

// The bracketed voice cues an older orientation let sessions write ("That fixed it. [relieved]").
export const ALLOWED_TAGS = [
	'laughs',
	'chuckles',
	'sighs',
	'pause',
	'warm',
	'reassuringly',
	'excited',
	'curious',
	'relieved',
] as const;

const ALLOWED_TAG_PATTERN = new RegExp(`\\s*\\[(?:${ALLOWED_TAGS.join('|')})\\]`, 'gi');

export const stripTags = (text: string): string =>
	// What is stored, shown, counted or matched reads the words alone.
	text.replace(ALLOWED_TAG_PATTERN, '').trim();

// A question often closes on its quote or bracket: 'asks "which one?"'.
export const endsInQuestion = (text: string): boolean => /\?["'”’)\]]*$/.test(stripTags(text));
