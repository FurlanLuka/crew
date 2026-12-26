/** The voice service takes 16 kHz mono PCM16 and speaks 24 kHz PCM16. */
export const MIC_RATE = 16_000;
export const SPEECH_RATE = 24_000;

/** Linear resampling: good enough for speech, and cheap enough for the audio thread's cadence. */
export const resample = (input: Float32Array, fromRate: number, toRate: number): Float32Array => {
	if (fromRate === toRate) {
		return input;
	}

	const ratio = fromRate / toRate;
	const length = Math.floor(input.length / ratio);
	const out = new Float32Array(length);

	for (let i = 0; i < length; i++) {
		const pos = i * ratio;
		const left = Math.floor(pos);
		const right = Math.min(left + 1, input.length - 1);
		const frac = pos - left;
		out[i] = (input[left] ?? 0) * (1 - frac) + (input[right] ?? 0) * frac;
	}

	return out;
};

export const floatToPcm16 = (input: Float32Array): Int16Array => {
	const out = new Int16Array(input.length);

	for (let i = 0; i < input.length; i++) {
		const s = Math.max(-1, Math.min(1, input[i] ?? 0));
		out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
	}

	return out;
};

export const pcm16ToFloat = (input: Int16Array): Float32Array => {
	const out = new Float32Array(input.length);

	for (let i = 0; i < input.length; i++) {
		out[i] = (input[i] ?? 0) / 0x8000;
	}

	return out;
};

export const base64ToPcm16 = (b64: string): Int16Array => {
	const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

	return new Int16Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 2));
};

/** Seconds of a message actually heard: what the voice service needs after a barge-in to know where it was cut. */
export const playedSeconds = ({
	startedAt,
	now,
	totalSeconds,
}: {
	startedAt: number | null;
	now: number;
	totalSeconds: number;
}): number =>
	startedAt === null
		? 0
		: Math.round(Math.max(0, Math.min(totalSeconds, now - startedAt)) * 100) / 100;
