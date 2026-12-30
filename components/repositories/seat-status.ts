import { utcDate } from '../../lib/utc-date'

interface Seat {
  resource_id: string
  status: string
  ends_at?: string | null
  current_period_end?: string | null
  trial_ends_at?: string | null
}

/**
 * What a repository seat is to its holder:
 *
 * - `ending`: cancelled, with access until its end date.
 * - `payment_failed`: the last charge was refused; access continues while it
 *   is retried.
 * - `suspended`: the retries ran out, or the seat is paused; no access until
 *   it is paid.
 * - `upgrading`: a plan change is being applied.
 */
export type SeatState =
  'active' | 'trial' | 'upgrading' | 'ending' | 'payment_failed' | 'suspended'

/** When a seat's access ends: `ends_at`, or the period's end without one. */
export function seatEndsAt(seat: Seat): string | null {
  return seat.ends_at ?? seat.current_period_end ?? null
}

/** A seat's state, or null for one that is no longer (or not yet) held. */
export function seatState(seat: Seat, now = new Date()): SeatState | null {
  switch (seat.status) {
    case 'active':
      return seat.trial_ends_at && utcDate(seat.trial_ends_at) > now
        ? 'trial'
        : 'active'
    case 'upgrading':
      return 'upgrading'
    case 'past_due':
      return 'payment_failed'
    case 'unpaid':
    case 'paused':
      return 'suspended'
    case 'canceled': {
      const endsAt = seatEndsAt(seat)
      return endsAt && utcDate(endsAt) > now ? 'ending' : null
    }
    default:
      return null
  }
}

/**
 * The seats held now, one per repository. A seat bought again while a
 * cancelled one runs out stands for both.
 */
export function heldSeats<T extends Seat>(seats: T[], now = new Date()): T[] {
  const byRepository = new Map<string, T>()
  for (const seat of seats) {
    const state = seatState(seat, now)
    if (!state) continue
    const other = byRepository.get(seat.resource_id)
    if (!other || (seatState(other, now) === 'ending' && state !== 'ending')) {
      byRepository.set(seat.resource_id, seat)
    }
  }
  return [...byRepository.values()]
}

/** `Jan 20, 2027`, in the reader's time zone. */
export function seatDate(value: string): string {
  return utcDate(value).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}
