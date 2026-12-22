/** `employeeEvent.*` needs an API key: without one the server answers 401 "API token required". */

import type { EmployeeStats } from "./Employee";

export type EmployeeEventGetHistoryInput = {
	/** One of the API key owner's employees; another owner's employee returned an empty list in one check. */
	employeeId: string;
};

/** The game client's values; `resolved` was seen live. */
export type EmployeeEventStatus = "scheduled" | "pending" | "resolved" | "cancelled";

export type EmployeeEventBand = "crit" | "success" | "fail" | "critFail";

export type EmployeeEventCastMember = {
	employee: string;
	name: string;
	gender: "male" | "female";
	nationality: string;
	company: string;
};

export type EmployeeEventCost = {
	/** `money`, `energy` or `item` in the live samples. */
	type: string;
	/** Absent on an `item` cost, which has `itemCode` and `quantity` instead. */
	amount?: number;
	itemCode?: string;
	quantity?: number;
};

/** One term of an option's success chance. */
export type EmployeeEventChanceLine = {
	source: string;
	value: number;
	input?: number;
	stat?: string;
	trait?: string;
};

export type EmployeeEventOption = {
	costs: EmployeeEventCost[];
	/** Success chance in percent; absent on an option without a roll. */
	chance?: number;
	lines?: EmployeeEventChanceLine[];
	/** A roll below this is a critical success. */
	critBelow?: number;
	/** A roll from this value up is a critical failure. */
	critFailFrom?: number;
};

export type EmployeeEventAppliedEffect = {
	type: string;
	/** Absent on a `money` and a `schedule` effect. */
	employee?: string;
	delta?: number;
	stat?: string;
	until?: string;
	value?: number;
	/** `"full"` can stand in for the number on a `toolDurability` effect. */
	amount?: number | "full";
	/** On a `schedule` effect, with `activateAt`. */
	code?: string;
	activateAt?: string;
	/** On a `gainTrait` effect. */
	trait?: string;
};

/** An employee as an event found or left them. */
export type EmployeeEventImpactState = {
	production: number;
	wage: number;
	itemCode: string;
	stats: EmployeeStats;
	happiness: number;
	productionBonus: number;
	potential: number;
	potentialMax: number;
	tool?: { code: string; state: number; maxState: number };
};

export type EmployeeEventImpact = {
	employee: string;
	name: string;
	nationality: string;
	before: EmployeeEventImpactState;
	after: EmployeeEventImpactState;
};

export type EmployeeEventOutcome = {
	/** Index into `options`. */
	option: number;
	band: EmployeeEventBand;
	/** `true` when the game picked the option itself. */
	auto: boolean;
	/** Absent when the picked option has no roll. */
	roll?: number;
	applied: EmployeeEventAppliedEffect[];
	/** On 19 of 29 outcomes read on 2026-12-22. */
	impact?: EmployeeEventImpact[];
};

export type EmployeeEvent = {
	_id: string;
	/** The owner's user id. */
	owner: string;
	code: string;
	status: EmployeeEventStatus;
	/** Employee ids. */
	participants: string[];
	cast: EmployeeEventCastMember[];
	/** Event-specific values such as `itemCode`, `wage` or `toolFamily`. */
	params: Record<string, unknown>;
	options: EmployeeEventOption[];
	/** Index into `options`. */
	defaultOption: number;
	/** On 5 of 30 events read on 2026-12-22, as was `chainParent`. */
	activateAt?: string;
	chainParent?: string;
	expiresAt: string;
	/** Set once the event is resolved. */
	resolvedAt?: string;
	/** Set once the event is resolved. */
	outcome?: EmployeeEventOutcome;
	createdAt: string;
	updatedAt: string;
};

export type EmployeeEventCustomEndpoints = {
	/**
	 * The API key owner's events, described as the pending ones plus auto-picked outcomes not
	 * yet seen. The live sample was empty; rows are typed as the documents `getHistory` returns.
	 */
	"employeeEvent.getMine": { output: EmployeeEvent[] };
	/** How many events wait for the API key owner. */
	"employeeEvent.getPendingCount": { output: number };
	/** Resolved events, the last one resolved first. */
	"employeeEvent.getHistory": {
		input: EmployeeEventGetHistoryInput;
		output: EmployeeEvent[];
	};
};
