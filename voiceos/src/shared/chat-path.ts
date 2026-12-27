// Chat's addresses that are written outside the page too: a notification opens one.
export const CHAT_PATH = '/chat';

// Names Home, where CHAT_PATH leaves a workspace on whatever it showed.
export const CHAT_HOME_PATH = `${CHAT_PATH}/home`;

export const chatSessionPath = (ref: string): string =>
	`${CHAT_PATH}/session/${ref
		.split('/')
		.map((part) => encodeURIComponent(part))
		.join('/')}`;
