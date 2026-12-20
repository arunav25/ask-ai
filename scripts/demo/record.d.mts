export interface RunOptions {
  out?: string
  smoke?: boolean
  serverCmd?: string[]
  playwrightCmd?: string[]
  reset?: (dir: string) => void
}
export function runWithServer(o?: RunOptions): Promise<{ code: number; failure?: string }>
