// "What you can say": one list of examples, each naming the action that answers it, so a test keeps
// the page from promising words nothing hears.
export interface SayExample {
	says: string;
	does: string;
	// A root's id, an action's of an open session (one per task or server: its id's first part), or what
	// voice itself does.
	action: { on: 'anywhere' | 'session' | 'voice'; id: string };
}

export interface SayGroup {
	head: string;
	examples: SayExample[];
}

const anywhere = (id: string): SayExample['action'] => ({ on: 'anywhere', id });

const onSession = (id: string): SayExample['action'] => ({ on: 'session', id });

export const SAY_GROUPS: SayGroup[] = [
	{
		head: 'Setup',
		examples: [
			{
				says: 'open Setup',
				does: 'Shows the session that sets things up',
				action: anywhere('crew'),
			},
			{
				says: 'ask Setup to add the signals repo',
				does: 'Sends it, wherever you are',
				action: anywhere('ask_crew'),
			},
			{
				says: 'show my workstreams',
				does: 'Lists them, on every machine',
				action: anywhere('workstreams'),
			},
		],
	},
	{
		head: 'Sessions',
		examples: [
			{
				says: 'go home',
				does: 'What you can do, and what needs you',
				action: anywhere('home'),
			},
			{ says: 'open store-front', does: 'Shows its conversation', action: anywhere('find') },
			{
				says: 'activate checkout api on studio-mini',
				does: 'Starts it on that machine',
				action: anywhere('activate_named'),
			},
			{
				says: 'deactivate signals',
				does: 'Stops it, keeps the conversation',
				action: anywhere('deactivate_named'),
			},
			{
				says: 'start a session called research',
				does: 'Asks which machine',
				action: anywhere('start_session'),
			},
			{
				says: 'rename signals to billing',
				does: 'Gives it that name everywhere',
				action: anywhere('rename_named'),
			},
		],
	},
	{
		head: 'Groups',
		examples: [
			{ says: 'put signals in work', does: 'Moves it there', action: anywhere('group_named') },
			{ says: 'show the work group', does: 'Lists its sessions', action: anywhere('group') },
		],
	},
	{
		head: 'In a conversation',
		examples: [
			{
				says: 'dictation, run the cart tests',
				does: 'Writes a message. End with “send”',
				action: onSession('send'),
			},
			{ says: 'dev servers', does: 'Opens them on the right', action: onSession('servers') },
			{
				says: 'open the page',
				does: 'Opens its app in a new tab',
				action: onSession('open_page'),
			},
			{ says: 'show the agents', does: 'Lists its sub-agents', action: onSession('runs') },
			{
				says: 'show the changelog',
				does: 'What was done here, by piece of work',
				action: onSession('changelog'),
			},
			{ says: 'stop', does: 'Ends what it is doing', action: onSession('interrupt') },
		],
	},
	{
		head: 'Tasks',
		examples: [
			{
				says: 'new task: fix the cart totals',
				does: 'Asks first, then adds it',
				action: onSession('new_task'),
			},
			{
				says: 'close task 4',
				does: 'Closes it at once. Asks first if it is running',
				action: onSession('close_now'),
			},
			{
				says: 'show closed tasks',
				does: 'Lists them, to reopen one',
				action: onSession('closed_tasks'),
			},
		],
	},
	{
		head: 'When you talk to someone else',
		examples: [
			{
				says: 'stop listening',
				does: 'Nothing you say does anything or is sent',
				action: { on: 'voice', id: 'stop' },
			},
			{
				says: 'listen',
				does: 'Hears you again. Say it on its own',
				action: { on: 'voice', id: 'listen' },
			},
		],
	},
	{
		head: 'From anywhere',
		examples: [
			{ says: 'what needs me', does: 'Opens what waits on you', action: anywhere('needs') },
			{
				says: 'show the code for my phone',
				does: 'Opens Phone and tablet',
				action: anywhere('settings_section'),
			},
		],
	},
];
