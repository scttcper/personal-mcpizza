import type { ComponentProps, CSSProperties } from 'react';
import { cn } from '@/lib/utils';

/**
 * The MCPizza mark: a pizza seen from above. A lit slice is a tool, so the mark doubles
 * as a gauge of how many tools an identity has.
 */

const CENTER = 50;
const CRUST = 45;
const INNER = 8;
const OUTER = 37;
/** Width of the cut between slices, in viewBox units. */
const CUT = 5;

const point = (radius: number, degrees: number): string => {
  const radians = (degrees * Math.PI) / 180;
  return `${(CENTER + radius * Math.cos(radians)).toFixed(2)} ${(CENTER + radius * Math.sin(radians)).toFixed(2)}`;
};

/** Angle that keeps an edge a constant distance from the cut line at a given radius. */
const inset = (radius: number): number => (Math.asin(CUT / 2 / radius) * 180) / Math.PI;

/** Slice `index` of `count`, clockwise from twelve o'clock, with parallel-sided cuts. */
export function slicePath(index: number, count: number): string {
  const start = -90 + (360 / count) * index;
  const end = start + 360 / count;
  const a = inset(INNER);
  const b = inset(OUTER);
  return [
    `M${point(INNER, start + a)}`,
    `L${point(OUTER, start + b)}`,
    `A${OUTER} ${OUTER} 0 0 1 ${point(OUTER, end - b)}`,
    `L${point(INNER, end - a)}`,
    `A${INNER} ${INNER} 0 0 0 ${point(INNER, start + a)}Z`,
  ].join('');
}

function toppings(index: number, count: number): { cx: number; cy: number; r: number }[] {
  const middle = -90 + (360 / count) * (index + 0.5);
  const spread = 360 / count / 5;
  return [
    { radius: 28, degrees: middle - spread, r: 3.3 },
    { radius: 18, degrees: middle + spread, r: 2.5 },
  ].map(({ radius, degrees, r }) => {
    const [cx, cy] = point(radius, degrees).split(' ').map(Number) as [number, number];
    return { cx, cy, r };
  });
}

const fromCenter: CSSProperties = { transformBox: 'view-box', transformOrigin: '50% 50%' };

export function PizzaMark({
  filled = 1,
  slices = 8,
  detailed = false,
  animateFrom,
  stagger = 800,
  className,
  ...props
}: Omit<ComponentProps<'svg'>, 'children'> & {
  /** How many slices are lit. */
  filled?: number;
  slices?: number;
  /** Draw pepperoni on lit slices. Too fine for small sizes. */
  detailed?: boolean;
  /** Lit slices from this index on animate in, one after another. */
  animateFrom?: number;
  /** Milliseconds between animated slices. */
  stagger?: number;
}) {
  const lit = Math.max(0, Math.min(filled, slices));
  return (
    <svg viewBox="0 0 100 100" fill="none" aria-hidden="true" className={cn('shrink-0', className)} {...props}>
      <circle cx={CENTER} cy={CENTER} r={CRUST} className="stroke-brand-crust" strokeWidth={5} />
      {Array.from({ length: slices }, (_, index) => (
        <path key={index} d={slicePath(index, slices)} className="fill-foreground/12" />
      ))}
      {Array.from({ length: lit }, (_, index) => {
        const animated = animateFrom !== undefined && index >= animateFrom;
        return (
          <g
            key={index}
            className={cn(animated && 'animate-slice-in motion-reduce:animate-none')}
            style={animated ? { ...fromCenter, animationDelay: `${(index - animateFrom + 1) * stagger}ms` } : undefined}
          >
            <path d={slicePath(index, slices)} className="fill-brand stroke-brand" strokeWidth={2} strokeLinejoin="round" />
            {detailed &&
              toppings(index, slices).map((dot) => <circle key={`${dot.cx}-${dot.cy}`} {...dot} className="fill-brand-topping" />)}
          </g>
        );
      })}
    </svg>
  );
}

/** The name with the pun showing: MCP, then the rest of the pizza. */
export function Wordmark({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span className={cn('font-semibold tracking-tight whitespace-nowrap', className)} {...props}>
      Personal MCP<span className="text-muted-foreground">izza</span>
    </span>
  );
}
