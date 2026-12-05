export function paginateMatchRows(rows=[],{offset=0,limit=20}={}) {
  const all=Array.isArray(rows)?rows:[];
  const start=Math.max(0,Math.trunc(Number(offset)||0));
  const size=Math.max(1,Math.min(2000,Math.trunc(Number(limit)||20)));
  const items=all.slice(start,start+size);
  const nextOffset=start+items.length;
  return {items,nextOffset,hasMore:nextOffset<all.length,total:all.length};
}
