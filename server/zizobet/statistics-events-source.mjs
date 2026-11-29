/**
 * Read the Zizobet "Match statistics and events" payload as the canonical
 * incident source. The provider may wrap its Events array differently between
 * live/detail responses. Never use the separate Match Events view as fallback:
 * it can lag behind VAR corrections.
 */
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
 const keys=['Events','events','Incidents','incidents','TimeLines','Timelines','timeline'];
 for(const root of roots){
  if(Array.isArray(root))return root;
  if(!root||typeof root!=='object')continue;
  for(const key of keys)if(Array.isArray(root[key]))return root[key];
  for(const nested of [root.Data,root.data,root.Match,root.match,root.EventList,root.eventList]){
   if(Array.isArray(nested))return nested;
   if(nested&&typeof nested==='object')
    for(const key of keys)if(Array.isArray(nested[key]))return nested[key];
  }
 }
 // Legacy detail snapshots remain supported, but only after the dedicated
 // statistics-and-events payload has been checked.
 return Array.isArray(data?.TimeLines)?data.TimeLines:undefined;
}
