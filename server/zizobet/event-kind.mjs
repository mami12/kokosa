/** Canonicalize the corner incident labels used by Zizobet TimeLines. */
export function isZizobetCornerEventType(value){
 const label=String(value??'').trim().toLowerCase()
  .replace(/[_-]+/g,' ').replace(/\s+/g,' ');
 return /^(?:corner(?: kick)?(?: awarded| won| taken)?)$/.test(label);
}
