export const isAsciiName = x => typeof x === 'string' && x.trim().length > 0 && /^[\x20-\x7e]+$/.test(x) && x.toLowerCase() !== 'none';
const dense = xs => { for (let i = 0; i < xs.length; i++) if (!Object.hasOwn(xs, i)) return false; return true; };
export const uniqueNames = xs => dense(xs) && xs.every(isAsciiName) && new Set(xs.map(x => x.toLowerCase())).size === xs.length;
export const sameNames = (a, b) => a.length === b.length && dense(a) && dense(b) && new Set(a).size === a.length && new Set(b).size === b.length && a.every(x => b.includes(x));
