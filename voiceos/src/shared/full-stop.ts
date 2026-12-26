/** A title's or a name's end: a sentence's full stop goes, the dots of "and so on..." stay. */
export const withoutFullStop = (text: string): string => text.replace(/(?<!\.)\.$/, '');
