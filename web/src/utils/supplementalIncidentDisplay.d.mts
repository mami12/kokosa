import type {MatchEvent} from '../types';

export type IncidentCounterPair={home:number;away:number}|null|undefined;
export interface SupplementalIncidentCounters {
  goal?:IncidentCounterPair;
  corner?:IncidentCounterPair;
  card?:IncidentCounterPair;
}

/** Secondary events admitted for display after deduplication and counter reconciliation. */
export function verifiedSupplementalIncidents(
  primary:MatchEvent[],
  supplemental:MatchEvent[],
  expected?:SupplementalIncidentCounters
):MatchEvent[];
