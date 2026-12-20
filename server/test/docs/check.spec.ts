import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error plain ES module without types
import { checkDocs, extractLinks, headingSlugs, R12_TOPICS } from '../../../scripts/docs/check.mjs'

const repoRoot = path.resolve(import.meta.dirname, '../../..')
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'docs-check-'))
  dirs.push(root)
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), body)
  }
  return root
}

const index = (rows: string[] = R12_TOPICS) =>
  ['## R12 topic index', '', '| Topic | Doc | Command | Evidence |', '| --- | --- | --- | --- |']
    .concat(rows.map((t) => `| ${t} | [A](docs/A.md) | \`npm run build\` | [E](docs/E.md) |`))
    .join('\n')
const base = (readme = index(), extra: Record<string, string> = {}) => ({
  'package.json': JSON.stringify({ scripts: { build: 'x' } }),
  'README.md': readme,
  'docs/A.md': '# A\n\n## Sub `code` part\n\n## Same\n\n## Same\n',
  'docs/E.md': '# E\n',
  ...extra,
})
const messages = async (root: string) => (await checkDocs(root)).failures.map((f: { file: string; line: number; message: string }) => `${f.file}:${f.line}: ${f.message}`)

describe('docs:check', () => {
  it('passes a valid tree', async () => {
    expect(await messages(tree(base()))).toEqual([])
  })

  it('fails on a broken link with file and line', async () => {
    const root = tree(base(`${index()}\n\n[x](docs/missing.md)\n`))
    expect(await messages(root)).toEqual([expect.stringMatching(/^README\.md:\d+: broken link: docs\/missing\.md$/)])
  })

  it('matches paths case-sensitively', async () => {
    const root = tree(base(`${index()}\n\n[x](docs/a.md)\n`))
    expect((await messages(root))[0]).toContain('broken link: docs/a.md')
  })

  it('checks anchors, including code spans and duplicate headings', async () => {
    const ok = tree(base(`${index()}\n\n[a](docs/A.md#sub-code-part) [b](docs/A.md#same-1) [c](#r12-topic-index)\n`))
    expect(await messages(ok)).toEqual([])
    const bad = tree(base(`${index()}\n\n[a](docs/A.md#nope)\n`))
    expect((await messages(bad))[0]).toContain('anchor not found: docs/A.md#nope')
  })

  it('ignores fenced code, inline code and external links; handles CRLF and query strings', async () => {
    const body = `${index()}\n\n\`\`\`\n[x](gone.md)\n\`\`\`\n\`[y](gone.md)\` [h](https://example.com/x) [m](mailto:a@b.c) [q](docs/E.md?plain=1)\n`
    expect(await messages(tree(base(body.replace(/\n/g, '\r\n'))))).toEqual([])
  })

  it('fails on an unknown npm script but accepts flags and wildcards', async () => {
    const bad = tree(base(`${index()}\n\n\`\`\`bash\nnpm run nope\n\`\`\`\n`))
    expect((await messages(bad))[0]).toContain('unknown npm script: nope')
    const ok = tree(base(`${index()}\n\n\`npm run build -- --x\` and \`npm run build:*\`\n`))
    expect(await messages(ok)).toEqual([])
  })

  it('fails on a missing R12 topic and on a missing evidence path', async () => {
    const missing = tree(base(index((R12_TOPICS as string[]).slice(1))))
    expect((await messages(missing))[0]).toContain(`R12 topic missing: ${R12_TOPICS[0]}`)
    const noEvidence = tree(base(index().replace('[E](docs/E.md)', '[E](docs/gone.md)'), {}))
    expect((await messages(noEvidence)).some((m: string) => m.includes('missing path: docs/gone.md'))).toBe(true)
  })

  it('fails on a host path', async () => {
    const root = tree(base(`${index()}\n\nsee /home/someone/x\n`))
    expect((await messages(root))[0]).toContain('host path')
  })

  it('fails on README and config.ts env var drift', async () => {
    const readme = (rows: string[]) => `${index()}\n\n## Environment variables\n\n| Variable | Meaning |\n| --- | --- |\n${rows.join('\n')}\n`
    const config = 'const s = {\n  PORT: a,\n  ASK_AI_FOO: b,\n}\n'
    const files = (rows: string[]) => base(readme(rows), { 'server/src/config.ts': config, '.env.example': 'PORT=1\n' })
    expect(await messages(tree(files(['| `PORT` | x |', '| `ASK_AI_FOO` | y |'])))).toEqual([])
    const ghost = await messages(tree(files(['| `PORT` | x |', '| `ASK_AI_FOO` | y |', '| `ASK_AI_GHOST` | z |'])))
    expect(ghost).toEqual([expect.stringMatching(/^README\.md:\d+: env var not in config.ts or .env.example: ASK_AI_GHOST$/)])
    const omitted = await messages(tree(files(['| `PORT` | x |'])))
    expect(omitted).toEqual(['server/src/config.ts:3: config variable missing from README table: ASK_AI_FOO'])
  })

  it('rejects a missing root', async () => {
    await expect(checkDocs(path.join(tmpdir(), 'does-not-exist-docs-check'))).rejects.toThrow(/root not found/)
  })

  it('extracts links and slugs', () => {
    expect(extractLinks('a [b](c.md "t") <https://x.y>\n[r]: d.md')).toEqual([
      { line: 1, target: 'c.md' },
      { line: 1, target: 'https://x.y' },
      { line: 2, target: 'd.md' },
    ])
    expect([...headingSlugs('# Real vs. mocked!\n```\n# no\n```')]).toEqual(['real-vs-mocked'])
  })

  it('the CLI exits 1 on a broken link', () => {
    const root = tree(base(`${index()}\n\n[x](nope.md)\n`))
    const r = spawnSync('node', [path.join(repoRoot, 'scripts/docs/check.mjs'), '--root', root], { encoding: 'utf8' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('README.md:')
  })

  it('guards the acceptance audit: R01–R14 once, evidence paths, no Pending row', async () => {
    const rows = (ids: string[], path = 'docs/E.md') => ids.map((id) => `| ${id} | Verified | \`${path}\` |`).join('\n')
    const all = Array.from({ length: 14 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`)
    const audit = (body: string) => `# Audit\n\n## Verdicts\n\n| ID | Verdict | Evidence |\n| --- | --- | --- |\n${body}\n`
    const todo = (row: string) => `## Evidence index\n\n| A | B | C |\n| --- | --- | --- |\n${row}\n`
    const run = async (a: string, t: string) => messages(tree(base(index(), { 'docs/AUDIT.md': a, 'TODO.md': t })))
    expect(await run(audit(rows(all)), todo('| R01 | x | Verified |'))).toEqual([])
    expect(await run(audit(rows(all.slice(1))), todo('| R01 | x | ok |'))).toEqual([expect.stringContaining('R01 must appear exactly once in Verdicts (found 0)')])
    expect(await run(audit(`${rows(all)}\n${rows(['R02'])}`), todo('| R01 | x | ok |'))).toEqual([expect.stringContaining('R02 must appear exactly once in Verdicts (found 2)')])
    expect(await run(audit(rows(all, 'docs/missing.md')), todo('| R01 | x | ok |'))).toHaveLength(14)
    expect(await run(audit(rows(all)), todo('| R01 | x | Pending |'))).toEqual([expect.stringContaining('still says Pending')])
  })

  it('the repository docs pass', async () => {
    expect(await messages(repoRoot)).toEqual([])
  })
})
