import { runBenchCli } from '../bench/cli.js'

process.exitCode = await runBenchCli(process.argv.slice(2), { out: (s) => console.log(s), err: (s) => console.error(s) })
