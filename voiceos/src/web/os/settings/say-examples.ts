// "What you can say": one list of examples, each naming the action that answers it, so a test keeps
// the page from promising words nothing hears.
export interface SayExample {
	says: string;
	does: string;
	// A root's id, or an action's of an open session.
	action: { on: 'anywhere' | 'session'; id: string };
}

export interface SayGroup {
	head: string;
	examples: SayExample[];
}

const anywhere = (id: string): SayExample['action'] => ({ on: 'anywhere', id });

const onSession = (id: string): SayExample['action'] => ({ on: 'session', id });

export const SAY_GROUPS: SayGroup[] = [
	{
		head: 'Sessions',
		examples: [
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
			{ says: 'stop', does: 'Ends what it is doing', action: onSession('interrupt') },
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
