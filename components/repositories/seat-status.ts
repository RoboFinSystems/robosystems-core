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
 * - `suspended`: the retries ran out; no access until it is paid.
 * - `paused`: set aside by support. No payment failed, and paying does not
 *   lift it.
 * - `setting_up`: ordered, and not ready yet.
 * - `upgrading`: a plan change is being applied.
 */
export type SeatState =
  | 'active'
  | 'trial'
  | 'upgrading'
  | 'ending'
  | 'payment_failed'
  | 'suspended'
  | 'paused'
  | 'setting_up'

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
      return 'suspended'
    case 'paused':
      return 'paused'
    case 'pending':
    case 'provisioning':
      return 'setting_up'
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
 * cancelled one runs out stands for both. A checkout has no repository on its
 * row until setup is done, so one that was declined is not a seat.
 */
export function heldSeats<T extends Seat>(seats: T[], now = new Date()): T[] {
  const byRepository = new Map<string, T>()
  for (const seat of seats) {
    const state = seatState(seat, now)
    if (!state || !seat.resource_id) continue
    const other = byRepository.get(seat.resource_id)
    if (!other || (seatState(other, now) === 'ending' && state !== 'ending')) {
      byRepository.set(seat.resource_id, seat)
    }
  }
  return [...byRepository.values()]
}

/** Whether an order is being set up; its row may not name the repository. */
export function isSettingUp(seats: Seat[]): boolean {
  return seats.some((seat) => seatState(seat) === 'setting_up')
}

/** `Jan 20, 2027`, in the reader's time zone. */
export function seatDate(value: string): string {
  return utcDate(value).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}
