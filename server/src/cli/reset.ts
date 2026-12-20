import '../warnings.js'
const { resetDataDir } = await import('../storage/seed.js')

const dir = process.env.ASK_AI_DATA_DIR ?? './data'
try {
  resetDataDir(dir)
  process.stdout.write(`reset ${dir} to the seeded state (stop the server first)\n`)
} catch (e) {
  process.stderr.write(`ask-ai reset failed: ${e instanceof Error ? e.message : String(e)}\n`)
  process.exit(1)
}
