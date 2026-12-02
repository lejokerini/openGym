// Sharing the nutrition link with the server, so a trainer sees the numbers (api/sources/nutrition-links.js,
// docs/TRAINERS.md "Nutrition"). The device link (sister-nutrition.js) keeps its token on the phone;
// "Share with my trainer" hands that same token to the server, which only uses it to read the day
// totals at its own NUTRITION_URL when a trainer with nutrition at See opens the member.
// Also the trainer side: what the nutrition card shows from the summary the server read.

import { api } from './api.js'
import { secureGet } from './coach-secrets.js'
import { TOKEN_KEY, cleanUrl, nutritionSummary } from './sister-nutrition.js'

const DAY = 86400000
const isoAt = ms => new Date(ms).toISOString().slice(0, 10)

/** The device and the server read the same nutrition app: only then is the token worth sharing. */
export function sameApp(deviceUrl, serverUrl) {
  const a = cleanUrl(deviceUrl), b = cleanUrl(serverUrl)
  return !!a && a === b
}

/** { available, url, linked, hint?, at? } for this profile. */
export const shareInfo = () => api('/api/nutrition/link')

/** Share this device's token. Rejects with e.data.code: 'revoked', 'unreachable', 'notnutrition', 'token'. */
export async function shareWithTrainer() {
  const token = await secureGet(TOKEN_KEY)
  if (!token) throw Object.assign(new Error('no token on this device'), { data: { code: 'revoked' } })
  return api('/api/nutrition/link', { method: 'PUT', body: JSON.stringify({ token }) })
}

export const stopSharing = () => api('/api/nutrition/link', { method: 'DELETE', body: '{}' })

/**
 * The trainer's nutrition card, from the summary the server read for the member: the 7 days
 * before `today` (today is still being logged), averaged the way the report does it. null when
 * nothing was logged in them.
 */
export function trainerNutrition(summary, today) {
  if (!summary || !Array.isArray(summary.days) || !/^\d{4}-\d{2}-\d{2}$/.test(today || '')) return null
  const end = Date.parse(today + 'T12:00:00Z')
  const from = isoAt(end - 7 * DAY), to = isoAt(end - DAY)
  const days = summary.days
    .filter(d => d && d.date >= from && d.date <= to)
    .map(d => ({ ...d, partial: d.logged === false }))
  return nutritionSummary(days, { from, to })
}
