/* The member's nutrition link, kept on the server so a trainer's dashboard can show it
 * (docs/TRAINERS.md, "Nutrition"; docs/dev/SISTER_APPS.md).
 *
 * The device link (frontend lib/sister-nutrition.js) keeps its `summary:read` token on the phone.
 * A member who also wants their trainer to see the numbers shares that same token with the
 * server, from the openNutrition card ("Share with my trainer"). It is sealed here with the
 * integrations key (integrations/crypto.js), bound to the member's id, and only ever used by
 * sources/nutrition.js to ask NUTRITION_URL for the summary, when a trainer whose grant has
 * nutrition at See opens the member. The token never leaves the server again: not to the trainer,
 * not in an answer, not in a backup of the profile document.
 *
 *   db.nutritionLinks = [{ userId, seal, hint, at }]
 */
import { seal, open } from '../integrations/crypto.js';

export const NUTRITION_TOKEN_RE = /^on_[A-Za-z0-9_-]{16,200}$/;
const aad = uid => 'nutrition:' + uid;

/** `dbOf()` answers the live db.json object, `save()` writes it. */
export function createNutritionLinks({ dbOf, save, key, now = Date.now }) {
  const rows = () => {
    const db = dbOf();
    if (!Array.isArray(db.nutritionLinks)) db.nutritionLinks = [];
    return db.nutritionLinks;
  };
  const row = uid => rows().find(r => r && r.userId === uid) || null;
  const keep = list => { dbOf().nutritionLinks = list; save(); };
  const view = uid => {
    const r = row(uid);
    return r ? { linked: true, hint: r.hint, at: r.at } : { linked: false };
  };
  return {
    /** What the member may see about their own link: never the token. */
    view,
    /** The token for the source, or null (not shared, or sealed under another secret). */
    tokenFor(uid) {
      const r = row(uid);
      return r && key ? open(key, r.seal, aad(uid)) : null;
    },
    set(uid, token) {
      if (!key) throw Object.assign(new Error('the server secret is missing'), { status: 503 });
      if (!NUTRITION_TOKEN_RE.test(String(token || ''))) throw Object.assign(new Error('not a summary token'), { status: 400, code: 'token' });
      keep([...rows().filter(r => r && r.userId !== uid), { userId: uid, seal: seal(key, token, aad(uid)), hint: String(token).slice(-4), at: now() }]);
      return view(uid);
    },
    remove(uid) {
      const had = rows().some(r => r && r.userId === uid);
      if (had) keep(rows().filter(r => r && r.userId !== uid));
      return had;
    },
  };
}
