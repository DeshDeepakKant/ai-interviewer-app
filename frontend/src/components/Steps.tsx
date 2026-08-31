/** `value` of `max` as filled steps. Decoration: always put the same thing in words beside it. */
export function Steps({
  value,
  max,
  className = '',
}: {
  value: number
  max: number
  className?: string
}) {
  return (
    <span aria-hidden="true" className={`flex gap-1 ${className}`}>
      {Array.from({ length: max }, (_, step) => (
        <span
          key={step}
          className={`h-2 min-w-1.5 flex-1 rounded-[2px] transition-colors duration-300 ${step < value ? 'bg-current' : 'bg-rule'}`}
        />
      ))}
    </span>
  )
}
