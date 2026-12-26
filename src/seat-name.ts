/** Shared exact-case identity for registered seats; specialist IDs are separate. */
export function isSeatName(value:unknown): value is string {
  return typeof value==='string' && /^[A-Za-z0-9_.-]{1,64}$/.test(value) && !Object.hasOwn(Object.prototype, value);
}
/** Filesystem credentials can alias on case-insensitive hosts. Never guess a rename. */
export function uniqueSeatNames(values:unknown):string[] {
  if(!Array.isArray(values))throw new Error('Invalid mailbox roster.');
  const names=new Map<string,string>();
  for(const value of values){
    if(!isSeatName(value))throw new Error('Invalid seat name: expected 1..64 ASCII letters, digits, underscore, dot or hyphen.');
    const lower=value.toLowerCase(),prior=names.get(lower);
    if(prior!==undefined&&prior!==value)throw new Error('Case-only seat collision; reconcile roster before continuing.');
    names.set(lower,value);
  }
  return [...names.values()].sort();
}
