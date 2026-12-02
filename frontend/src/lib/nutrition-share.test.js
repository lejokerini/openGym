// Sharing the nutrition link with the server for a trainer, and what the trainer's card shows.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const calls = []
let stored = null
vi.mock('./api.js', () => ({ api: async (path, opts = {}) => { calls.push({ path, ...opts }); return { ok: true } } }))
vi.mock('./coach-secrets.js', () => ({ secureGet: async () => stored, secureSet: async () => {}, secureRemove: async () => {} }))

const { sameApp, shareWithTrainer, stopSharing, trainerNutrition } = await import('./nutrition-share.js')

beforeEach(() => { calls.length = 0; stored = null })

describe('sameApp', () => {
  it('matches the device link and the server address however they are typed', () => {
    expect(sameApp('https://tracker-calorique.vercel.app/', 'tracker-calorique.vercel.app')).toBe(true)
    expect(sameApp('https://macro.example', 'https://other.example')).toBe(false)
    expect(sameApp('https://macro.example', null)).toBe(false)
    expect(sameApp('', '')).toBe(false)
  })
})

describe('sharing', () => {
  it('sends the token this device holds, and nothing without one', async () => {
    await expect(shareWithTrainer()).rejects.toMatchObject({ data: { code: 'revoked' } })
    expect(calls).toEqual([])
    stored = 'on_' + 'a'.repeat(32)
    await shareWithTrainer()
    expect(calls[0]).toMatchObject({ path: '/api/nutrition/link', method: 'PUT' })
    expect(JSON.parse(calls[0].body)).toEqual({ token: stored })
    await stopSharing()
    expect(calls[1]).toMatchObject({ path: '/api/nutrition/link', method: 'DELETE' })
  })
})

describe('trainerNutrition', () => {
  const T = { kcal: 2250, protein: 168 }
  const summary = { source: 'opennutrition', days: [
    { date: '2026-11-24', kcal: 3000, protein: 100, target: T, logged: true },            // 8 days back: out
    { date: '2026-11-25', kcal: 2100, protein: 170, target: T, logged: true, proteinMeals: 4 },
    { date: '2026-11-28', kcal: 2300, protein: 150, target: T, logged: true, proteinMeals: 2 },
    { date: '2026-12-01', kcal: 2200, protein: 166, target: T, logged: false },
    { date: '2026-12-02', kcal: 600, protein: 40, target: T, logged: true },              // today: still logging
  ] }

  it('averages the 7 days before today, like the report', () => {
    const n = trainerNutrition(summary, '2026-12-02')
    expect(n).toMatchObject({ days: 3, of: 7, kcal: 2200, protein: 162, kcalTarget: 2250, proteinTarget: 168, proteinMeals: 3, partial: true })
    // 170 and 166 reach 95 % of 168, 150 does not.
    expect(n.proteinHit).toBe(2)
    expect(n.proteinDays).toBe(3)
  })

  it('is null with nothing logged in those days, or nothing to read', () => {
    expect(trainerNutrition({ days: [summary.days[4]] }, '2026-12-02')).toBeNull()
    expect(trainerNutrition(null, '2026-12-02')).toBeNull()
    expect(trainerNutrition(summary, 'soon')).toBeNull()
  })
})
