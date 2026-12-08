import { describe, expect, it } from 'vitest'
import { weatherDay } from './weather.js'

const at = (hour: number, values: Partial<Parameters<typeof weatherDay>[0][number]> = {}) => ({
  timestamp: `2026-12-08T${String(hour).padStart(2, '0')}:00:00+01:00`,
  temperature: 2,
  precipitation: 0,
  wind_speed: 10,
  condition: 'dry',
  ...values,
})

describe('weatherDay', () => {
  it('sums up the working day and takes the worst condition', () => {
    const result = weatherDay(
      [
        at(3, { temperature: -8, condition: 'snow', precipitation: 5 }), // before work
        at(6, { temperature: -1.26 }),
        at(12, { temperature: 4.44, precipitation: 0.3, condition: 'rain', wind_speed: 31.6 }),
        at(15, { precipitation: 0.45, condition: 'fog' }),
        at(18, { temperature: null, precipitation: null, wind_speed: null, condition: null }),
        at(20, { condition: 'thunderstorm' }), // after work
        { ...at(12, { condition: 'hail' }), timestamp: '2026-12-09T12:00:00+01:00' },
      ],
      '2026-12-08',
    )
    expect(result).toEqual({
      minTemperature: -1.3,
      maxTemperature: 4.4,
      precipitationMm: 0.8,
      maxWindKmh: 32,
      condition: 'rain',
    })
  })

  it('handles missing values and days without records', () => {
    expect(weatherDay([], '2026-12-08')).toBeNull()
    expect(
      weatherDay(
        [at(9, { temperature: null, wind_speed: null, condition: 'unknown' })],
        '2026-12-08',
      ),
    ).toEqual({
      minTemperature: null,
      maxTemperature: null,
      precipitationMm: 0,
      maxWindKmh: null,
      condition: null,
    })
  })
})
