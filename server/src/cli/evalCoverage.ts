import { runEvalCoverage } from '../eval/cli.js'

process.exitCode = await runEvalCoverage(process.argv.slice(2), { out: (s) => console.log(s), err: (s) => console.error(s) })
