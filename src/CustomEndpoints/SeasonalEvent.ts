export type SeasonalEventGetOpenResponse = {
	/** The open event's code. The game's own client also handles `null`, for a time without an event. */
	event: string | null;
};

export type SeasonalEventCustomEndpoints = {
	/** The running event, such as Christmas. Answers without an API key. */
	"seasonalEvent.getOpen": { output: SeasonalEventGetOpenResponse };
};
