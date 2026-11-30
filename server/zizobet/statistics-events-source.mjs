/**
 * Read the Zizobet "Match statistics and events" payload as the canonical
 * incident source. The provider may wrap its Events array differently between
 * live/detail responses. Never use the separate Match Events view as fallback:
 * it can lag behind VAR corrections.
 */
export function zizobetStatisticsEventSectionPresent(data){
 const roots=[
  data?.MatchStatisticsAndEvents,data?.MatchStatisticsEvents,data?.StatisticsAndEvents,
  data?.Match?.MatchStatisticsAndEvents,data?.Match?.MatchStatisticsEvents,
  data?.Match?.StatisticsAndEvents,data?.statisticsAndEvents
 ];
 return roots.some(root=>root!=null)||Array.isArray(data?.TimeLines)||
  Array.isArray(data?.Match?.TimeLines);
}
export function zizobetStatisticsEventRows(data){
 const roots=[
  data?.MatchStatisticsAndEvents,
  data?.MatchStatisticsEvents,
  data?.StatisticsAndEvents,
  data?.Match?.MatchStatisticsAndEvents,
  data?.Match?.MatchStatisticsEvents,
  data?.Match?.StatisticsAndEvents,
  data?.statisticsAndEvents,
  data
 ];
 const keys=['Events','events','Incidents','incidents','TimeLines','Timelines','timeline','MatchEvents','matchEvents'];
 for(const root of roots.slice(0,-1)){
  if(Array.isArray(root))return root;
  if(!root||typeof root!=='object')continue;
  for(const key of keys)if(Array.isArray(root[key]))return root[key];
  for(const nested of [root.Data,root.data,root.Match,root.match,root.EventList,root.eventList]){
   if(Array.isArray(nested))return nested;
   if(nested&&typeof nested==='object')
    for(const key of [...keys,'MatchEvents','matchEvents'])if(Array.isArray(nested[key]))return nested[key];
  }
 }
 // If the dedicated section exists but has an unrecognized shape, do not
 // silently fall back to the separate event view or an older cached timeline.
 if(roots.slice(0,-1).some(root=>root!=null))return undefined;
 // Legacy detail snapshots remain supported only when no dedicated section
 // was returned by the provider.
 return Array.isArray(data?.TimeLines)?data.TimeLines:
  Array.isArray(data?.Match?.TimeLines)?data.Match.TimeLines:undefined;
}
