export const MAX_SCORE = 4

/** Whole scores as "3", averages as "2.4". */
export const formatScore = (value: number) =>
  Number.isInteger(value) ? String(value) : value.toFixed(1)

/** What a score on the 1 to 4 scale means, in the words of the rubric. */
export function scoreWord(value: number): string {
  if (value < 1.75) return 'Little shown'
  if (value < 2.5) return 'Partly shown'
  if (value < 3.5) return 'Solid'
  return 'Strong'
}
