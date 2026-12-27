// The setup row's button, pressed by voice too: Crew's card offers it as an action, which runs what the
// row's own button does.
let pressNow: (() => void) | null = null;

// Answers how to let go of it.
export const holdSetupNext = (press: () => void): (() => void) => {
	pressNow = press;

	return () => {
		if (pressNow === press) {
			pressNow = null;
		}
	};
};

// Whether there was one to press.
export const pressSetupNext = (): boolean => {
	pressNow?.();

	return pressNow !== null;
};
