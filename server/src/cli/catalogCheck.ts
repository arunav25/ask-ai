import { runCatalogCheck } from '../registry/catalogCheck.js'

const code = await runCatalogCheck(process.argv.slice(2), {
  out: (s) => console.log(s),
  err: (s) => console.error(s),
})
process.exitCode = code
