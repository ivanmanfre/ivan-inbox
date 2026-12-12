import { useCallback, useEffect, useState } from 'react'
import { onResume } from '../lib/resume'
import { fetchSeatHealth, type SeatHealthSummary } from '../lib/seatHealth'

// The guard writes seat_health_summary every ~2h; a refetch on return is plenty (one shared resume listener, lib/resume).
// A failed refetch keeps the last good summary (never blanks a Reconnect banner) and sets `failed`.
export function useSeatHealthState() {
  const [state, setState] = useState<{ summary: SeatHealthSummary | null; failed: boolean }>({ summary: null, failed: false })
  const refresh = useCallback(() => {
    fetchSeatHealth()
      .then(summary => setState({ summary, failed: false }))
      .catch(() => setState(prev => ({ ...prev, failed: true })))
  }, [])
  useEffect(() => {
    refresh()
    return onResume(refresh)
  }, [refresh])
  return state
}

export function useSeatHealth() {
  return useSeatHealthState().summary
}
