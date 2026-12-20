import '../warnings.js'
const { seedDataDir } = await import('../storage/seed.js')

const dir = process.env.ASK_AI_DATA_DIR ?? './data'
try {
  seedDataDir(dir)
  process.stdout.write(`seeded ${dir}\n`)
} catch (e) {
  process.stderr.write(`ask-ai seed failed: ${e instanceof Error ? e.message : String(e)}\n`)
  process.exit(1)
}
