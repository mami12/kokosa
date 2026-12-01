/**
 * Stable logical identity shared by the Zizobet Timeline and Dashboard proofs.
 * Provider-specific evidence rows remain separate; this key links the evidence
 * rows that describe the same ordinal event in one match.
 */
export function canonicalZizobetEventId(matchId, kind, team, cardColor, ordinal) {
  const id = Number(matchId);
  const index = Number(ordinal);
  if (!Number.isSafeInteger(id) || id < 1 ||
      !['goal','corner','card','foul'].includes(String(kind)) ||
      !['home','away'].includes(String(team)) ||
      !Number.isSafeInteger(index) || index < 1) return null;
  const color = cardColor == null || cardColor === '' ? 'none' : String(cardColor).toLowerCase();
  if (kind === 'card' && !['yellow','red','none'].includes(color)) return null;
  return ['zizobet', id, kind, team, color, index].join(':');
}
