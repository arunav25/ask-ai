import { runEval } from '../eval/cli.js'

process.exitCode = await runEval(process.argv.slice(2), { out: (s) => console.log(s), err: (s) => console.error(s) })
