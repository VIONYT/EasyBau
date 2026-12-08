/**
 * Wetter auf der Übersicht (DESIGN.md §7.3, opt-in): the working day (06–18 Uhr local time) of
 * hourly records from Bright Sky (DWD data) summed up into one line per Baustelle.
 */

/** One hourly record as Bright Sky returns it (timestamp in the requested time zone). */
export interface WeatherRecord {
  timestamp: string
  temperature: number | null
  /** mm in the past hour. */
  precipitation: number | null
  /** km/h. */
  wind_speed: number | null
  condition: string | null
}

export const WEATHER_CONDITIONS = [
  'dry',
  'fog',
  'rain',
  'sleet',
  'snow',
  'hail',
  'thunderstorm',
] as const
export type WeatherCondition = (typeof WEATHER_CONDITIONS)[number]

export interface WeatherDay {
  minTemperature: number | null
  maxTemperature: number | null
  precipitationMm: number
  maxWindKmh: number | null
  /** The worst condition of the working day (thunderstorm > hail > snow > sleet > rain > fog > dry). */
  condition: WeatherCondition | null
}

const round1 = (v: number) => Math.round(v * 10) / 10

export function weatherDay(records: readonly WeatherRecord[], date: string): WeatherDay | null {
  const day = records.filter((r) => {
    const hour = Number(r.timestamp.slice(11, 13))
    return r.timestamp.startsWith(date) && hour >= 6 && hour <= 18
  })
  if (!day.length) return null
  const values = (pick: (r: WeatherRecord) => number | null) =>
    day.map(pick).filter((v): v is number => typeof v === 'number')
  const temperatures = values((r) => r.temperature)
  const winds = values((r) => r.wind_speed)
  const rank = (c: string | null) => WEATHER_CONDITIONS.indexOf(c as WeatherCondition)
  const worst = day.reduce<number>((max, r) => Math.max(max, rank(r.condition)), -1)
  return {
    minTemperature: temperatures.length ? round1(Math.min(...temperatures)) : null,
    maxTemperature: temperatures.length ? round1(Math.max(...temperatures)) : null,
    precipitationMm: round1(values((r) => r.precipitation).reduce((s, v) => s + v, 0)),
    maxWindKmh: winds.length ? Math.round(Math.max(...winds)) : null,
    condition: worst < 0 ? null : (WEATHER_CONDITIONS[worst] as WeatherCondition),
  }
}
