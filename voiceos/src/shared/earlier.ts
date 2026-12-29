// How far back "the recent ones" of a workstream's earlier conversations go: what the page counts and
// says, and what crew is asked for.
export const RECENT_DAYS = 30;
export const RECENT_SINCE = `${RECENT_DAYS}d` as const;
