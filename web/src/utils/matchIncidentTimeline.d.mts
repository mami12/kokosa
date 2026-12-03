export interface PrimaryIncidentIdentity {
  kind?: string;
  team?: string;
  cardColor?: string | null;
  canonicalEventId?: string | number | null;
  providerEventId?: string | number | null;
}

export interface DashboardIncidentSource {
  primarySource?: string | null;
  status?: string | null;
  minuteSource?: string | null;
}

export function hasExactPrimaryIncidentMatch(
  primaryEvents: readonly PrimaryIncidentIdentity[],
  observation: PrimaryIncidentIdentity,
): boolean;

export function dashboardIncidentSourceLabel(
  observation?: DashboardIncidentSource | null,
  lang?: string,
): string;
