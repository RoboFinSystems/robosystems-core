import { useId } from 'react'

/**
 * A grid floor running away to a horizon, for the foot of a section. It is one plane of
 * square cells seen in perspective, and the perspective is worked out here and drawn as
 * lines: a plane tilted with a CSS transform is painted flat and resampled, and its far
 * lines, thinner than a pixel by then, break into dots. The horizon sits
 * perspective / tan(tilt) above the section's foot, about 480px here, and the floor fades
 * out before it reaches it. Drawn in the first brand colour (`--graph-1`). Decorative; it
 * is centred on the foot of its positioned parent, which should hide its overflow.
 */

const PERSPECTIVE = 900
const TILT = (62 * Math.PI) / 180
const CELL = 80
/** How far the floor runs before it has faded out, and how far it reaches to each side. */
const DEPTH_CELLS = 45
const SIDE_CELLS = 64

const SIN = Math.sin(TILT)
const HORIZON = (PERSPECTIVE * Math.cos(TILT)) / SIN
const DEPTH = DEPTH_CELLS * CELL
const HALF_WIDTH = SIDE_CELLS * CELL

/** How small a thing looks at a distance along the floor: 1 at the foot. */
function scaleAt(distance: number): number {
  return PERSPECTIVE / (PERSPECTIVE + distance * SIN)
}

/** How far above the foot a point at that distance is drawn. */
function riseAt(distance: number): number {
  return HORIZON * (1 - scaleAt(distance))
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

const TOP = riseAt(DEPTH)
const NARROWING = 1 - TOP / HORIZON

/** The lines that run across, nearest first. They thin with distance, to half a pixel. */
const ACROSS = Array.from({ length: DEPTH_CELLS }, (_, index) => {
  const distance = index * CELL
  return {
    y: round(-riseAt(distance)),
    width: round(Math.max(0.5, 1.25 * scaleAt(distance))),
    opacity: round(0.6 * (1 - distance / DEPTH)),
  }
})

/** The lines that run away: where each starts on the foot. All of them meet at the horizon. */
const AWAY = Array.from(
  { length: SIDE_CELLS * 2 + 1 },
  (_, index) => (index - SIDE_CELLS) * CELL
)

/** The fade of the lines that run away, as stops up the drawing: even steps of distance. */
const FADE_STEPS = 15
const FADE = Array.from({ length: FADE_STEPS + 1 }, (_, index) => {
  const distance = (index / FADE_STEPS) * DEPTH
  return {
    offset: round(riseAt(distance) / TOP),
    opacity: round(0.55 * (1 - distance / DEPTH)),
  }
})

export function GridFloor({ className = '' }: { className?: string }) {
  const fadeId = useId()
  const height = Math.ceil(TOP)

  return (
    <svg
      aria-hidden="true"
      className={`graph-floor pointer-events-none absolute bottom-0 left-1/2 max-w-none -translate-x-1/2 ${className}`}
      width={HALF_WIDTH * 2}
      height={height}
      viewBox={`${-HALF_WIDTH} ${-height} ${HALF_WIDTH * 2} ${height}`}
      fill="none"
      stroke="currentColor"
    >
      <defs>
        <linearGradient
          id={fadeId}
          gradientUnits="userSpaceOnUse"
          x1={0}
          y1={0}
          x2={0}
          y2={round(-TOP)}
        >
          {FADE.map((stop) => (
            <stop
              key={stop.offset}
              offset={stop.offset}
              stopColor="currentColor"
              stopOpacity={stop.opacity}
            />
          ))}
        </linearGradient>
      </defs>
      {ACROSS.map((line) => (
        <line
          key={line.y}
          x1={-HALF_WIDTH}
          x2={HALF_WIDTH}
          y1={line.y}
          y2={line.y}
          strokeWidth={line.width}
          strokeOpacity={line.opacity}
        />
      ))}
      <g stroke={`url(#${fadeId})`} strokeWidth={1}>
        {AWAY.map((x) => (
          <line
            key={x}
            x1={x}
            y1={0}
            x2={round(x * NARROWING)}
            y2={round(-TOP)}
          />
        ))}
      </g>
    </svg>
  )
}
