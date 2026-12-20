export interface Figure {
  id: string
  label: string
  text: string
}
export function benchFigures(report: unknown): Figure[]
