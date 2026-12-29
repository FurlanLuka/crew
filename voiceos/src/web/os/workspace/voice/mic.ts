import { floatToPcm16, MIC_RATE, resample } from './pcm.js';

// The worklet posts raw float frames; resampling and conversion happen on the main thread where they are testable
const WORKLET = `
class Capture extends AudioWorkletProcessor {
	process(inputs) {
		const channel = inputs[0] && inputs[0][0];
		if (channel) this.port.postMessage(channel.slice(0));
		return true;
	}
}
registerProcessor('voiceos-capture', Capture);
`;

export interface Mic {
	stop: () => void;
	/** After the page was away: the browser may have put its audio to sleep */
	resume: () => void;
	/** Sound is coming in: not ended, not muted by the browser, its audio awake */
	isCapturing: () => boolean;
	isMuted: () => boolean;
}

export interface MicHandlers {
	onChunk: (pcm: Int16Array) => void;
	/** The browser took the microphone away for good; never after `stop` */
	onEnded: () => void;
}

/** Streams the microphone as 16 kHz PCM16 chunks. Echo cancellation on: headphones still help. */
export const startMic = async ({ onChunk, onEnded }: MicHandlers): Promise<Mic> => {
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: {
			echoCancellation: true,
			noiseSuppression: true,
			autoGainControl: true,
			channelCount: 1,
		},
	});
	const context = new AudioContext();

	try {
		const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
		await context.audioWorklet.addModule(url);
		URL.revokeObjectURL(url);
	} catch (error) {
		// The mic is already live: release it before reporting, or its indicator stays lit
		for (const track of stream.getTracks()) {
			track.stop();
		}

		void context.close();
		throw error;
	}

	const source = context.createMediaStreamSource(stream);
	const node = new AudioWorkletNode(context, 'voiceos-capture');
	let buffer: Float32Array[] = [];
	let buffered = 0;
	const chunk = Math.round(context.sampleRate * 0.04);

	node.port.onmessage = (event: MessageEvent<Float32Array>) => {
		buffer.push(event.data);
		buffered += event.data.length;

		if (buffered < chunk) {
			return;
		}

		const joined = new Float32Array(buffered);
		let at = 0;

		for (const part of buffer) {
			joined.set(part, at);
			at += part.length;
		}

		buffer = [];
		buffered = 0;
		onChunk(floatToPcm16(resample(joined, context.sampleRate, MIC_RATE)));
	};

	source.connect(node);

	const [track] = stream.getAudioTracks();

	const resume = () => {
		// Refused only when closed, which nobody is waiting on
		context.resume().catch(() => undefined);
	};

	track?.addEventListener('ended', onEnded);
	resume();

	return {
		resume,
		isMuted: () => track?.muted === true,
		isCapturing: () => track?.readyState === 'live' && !track.muted && context.state === 'running',
		stop: () => {
			track?.removeEventListener('ended', onEnded);
			source.disconnect();
			node.disconnect();

			for (const track of stream.getTracks()) {
				track.stop();
			}

			void context.close();
		},
	};
};
