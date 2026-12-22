import type { RegionsObjectItem } from "../api/Responses";

/**
 * `region.getAll` returns the same documents as `region.getRegionsObject`. `currentPopulation` was
 * absent on 16 of 742 regions on 2026-12-22. When present, `activeBattle` is a populated battle
 * object, not an id.
 */
export type Region = RegionsObjectItem;

export type RegionCustomEndpoints = { "region.getAll": { output: Region[] } };
