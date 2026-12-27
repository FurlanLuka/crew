// What to say to Crew when nothing was said yet, pure: with the repos crew knows, else how to find
// them. A whole one is sent as it is; one that ends in a space goes into its box, to finish.
export const listSuggestions = (repos: string[]): string[] => {
	if (repos.length === 0) {
		return [
			'Find the repos on this Mac and help me pick the ones I work on',
			'Clone this repo and set it up: ',
			'Bring my crew setup over from another machine',
			'What can you do?',
		];
	}

	const picked = repos.slice(0, 2);

	return [
		`Make a workstream with ${picked.join(' and ')}, and start its dev servers`,
		'Add another repo: ',
		'Connect another machine',
		'What can you do?',
	];
};

// The first run's: one repo to start with, however it is found.
export const FIRST_PROJECT_ASKS = [
	'Find the repos on this Mac and help me set up the first one',
	'Clone this repo and set it up: ',
];
