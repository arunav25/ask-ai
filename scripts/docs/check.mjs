#!/usr/bin/env node
// Link, anchor, command and R12-topic checker for the Markdown docs.
// Offline and deterministic. Usage: node scripts/docs/check.mjs [--root dir]
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const R12_TOPICS = [
  'architecture and agent design',
  'catalog',
  'schemas',
  'registration',
  'tool selection',
  'context',
  'execution',
  'real vs mocked',
  'evaluation reproduction',
  'trade-offs',
  'limitations',
  'growth beyond 500 actions',
]

const ROOT_DOCS = ['README.md', 'PRD.md', 'ENGINEERING.md', 'TODO.md', 'CLAUDE.md']
const LEAK = /\/home\/|\/Users\/|C:\\Users|sk-ant-[A-Za-z0-9_-]{20,}/

/** Lines outside fenced code blocks, with their 1-based numbers. */
function proseLines(markdown) {
  const out = []
  let fence = null
  markdown.replace(/\r\n/g, '\n').split('\n').forEach((text, i) => {
    const m = /^\s*(```+|~~~+)/.exec(text)
    if (m) {
      if (!fence) fence = m[1][0]
      else if (m[1][0] === fence) fence = null
      return
    }
    if (!fence) out.push({ line: i + 1, text })
  })
  return out
}

export function extractLinks(markdown) {
  const links = []
  for (const { line, text } of proseLines(markdown)) {
    const bare = text.replace(/`[^`]*`/g, (s) => ' '.repeat(s.length))
    for (const m of bare.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)/g)) links.push({ line, target: m[1] })
    for (const m of bare.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/g)) links.push({ line, target: m[1] })
    for (const m of bare.matchAll(/<(https?:\/\/[^>\s]+)>/g)) links.push({ line, target: m[1] })
  }
  return links
}

/** GitHub heading slugs. Duplicates get -1, -2. */
export function headingSlugs(markdown) {
  const seen = new Map()
  const slugs = new Set()
  for (const { text } of proseLines(markdown)) {
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(text)
    if (!m) continue
    const base = m[1]
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[`*_~]/g, (c) => (c === '_' ? '_' : ''))
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .trim()
      .replace(/\s/g, '-')
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    slugs.add(n === 0 ? base : `${base}-${n}`)
  }
  return slugs
}

export function extractNpmCommands(markdown) {
  const found = []
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  let fence = false
  lines.forEach((text, i) => {
    if (/^\s*(```|~~~)/.test(text)) {
      fence = !fence
      return
    }
    const segments = fence ? [text] : [...text.matchAll(/`([^`]*)`/g)].map((m) => m[1])
    for (const seg of segments) {
      for (const m of seg.matchAll(/\bnpm run ([A-Za-z0-9:_-]*[A-Za-z0-9_-])(?![:A-Za-z0-9_-]*\*)/g)) found.push({ line: i + 1, script: m[1] })
    }
  })
  return found
}

async function listMarkdown(dir) {
  const out = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...(await listMarkdown(p)))
    else if (e.name.endsWith('.md')) out.push(p)
  }
  return out
}

/** Case-sensitive existence check through directory listings. */
async function existsExact(root, rel) {
  let cur = root
  for (const part of rel.split('/').filter((p) => p && p !== '.')) {
    let names
    try {
      names = await readdir(cur)
    } catch {
      return false
    }
    if (!names.includes(part)) return false
    cur = path.join(cur, part)
  }
  return true
}

function cells(row) {
  return row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
}

async function checkR12(root, readme, failures, slugCache) {
  const lines = readme.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => /^##\s+R12 topic index\s*$/.test(l))
  if (start < 0) {
    failures.push({ file: 'README.md', line: 1, rule: 'r12-topic', message: 'missing section "R12 topic index"' })
    return
  }
  const rows = new Map()
  for (let i = start + 1; i < lines.length && !/^#{1,6}\s/.test(lines[i]); i++) {
    if (!lines[i].startsWith('|')) continue
    const c = cells(lines[i])
    if (c.length >= 4 && !/^-+$/.test(c[0].replace(/:/g, ''))) rows.set(c[0].toLowerCase(), { line: i + 1, c })
  }
  for (const topic of R12_TOPICS) {
    const row = rows.get(topic)
    if (!row) {
      failures.push({ file: 'README.md', line: start + 1, rule: 'r12-topic', message: `R12 topic missing: ${topic}` })
      continue
    }
    const [, doc, command, evidence] = row.c
    if (!doc || !command || !evidence) {
      failures.push({ file: 'README.md', line: row.line, rule: 'r12-topic', message: `R12 topic "${topic}" needs Doc, Command and Evidence cells` })
      continue
    }
    for (const target of [...doc.matchAll(/\]\(([^)]+)\)/g), ...evidence.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1])) {
      const [file, frag] = target.split('#')
      if (!(await existsExact(root, file))) failures.push({ file: 'README.md', line: row.line, rule: 'r12-topic', message: `R12 topic "${topic}" points to a missing path: ${file}` })
      else if (frag && file.endsWith('.md')) {
        const slugs = slugCache.get(file) ?? headingSlugs(await readFile(path.join(root, file), 'utf8'))
        slugCache.set(file, slugs)
        if (!slugs.has(frag)) failures.push({ file: 'README.md', line: row.line, rule: 'r12-topic', message: `R12 topic "${topic}" anchor not found: ${target}` })
      }
    }
    if (!/\]\(/.test(evidence)) failures.push({ file: 'README.md', line: row.line, rule: 'r12-topic', message: `R12 topic "${topic}" evidence must be a link` })
  }
}

/** README env table vs server/src/config.ts and .env.example. Skipped when config.ts is absent. */
async function checkEnvVars(root, readme, failures) {
  const config = await readFile(path.join(root, 'server/src/config.ts'), 'utf8').catch(() => null)
  if (config === null) return
  const example = await readFile(path.join(root, '.env.example'), 'utf8').catch(() => '')
  const configNames = new Set([...config.matchAll(/^\s+([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]))
  const known = (n) => configNames.has(n) || new RegExp(`(^|[^A-Z0-9_])${n}([^A-Z0-9_]|$)`).test(example)
  const lines = readme.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => /^##\s+Environment variables\s*$/.test(l))
  if (start < 0) {
    failures.push({ file: 'README.md', line: 1, rule: 'env-var', message: 'missing section "Environment variables"' })
    return
  }
  const documented = new Set()
  for (let i = start + 1; i < lines.length && !/^#{1,6}\s/.test(lines[i]); i++) {
    if (!lines[i].startsWith('|')) continue
    const first = cells(lines[i])[0] ?? ''
    for (const m of first.matchAll(/`([^`]+)`/g)) {
      const name = m[1]
      if (!/^[A-Z][A-Z0-9_]*$/.test(name)) continue
      documented.add(name)
      if (!known(name)) failures.push({ file: 'README.md', line: i + 1, rule: 'env-var', message: `env var not in config.ts or .env.example: ${name}` })
    }
  }
  const section = lines.slice(start).join('\n')
  config.split('\n').forEach((text, i) => {
    const m = /^\s+([A-Z][A-Z0-9_]+):/.exec(text)
    if (m && !documented.has(m[1]) && !section.includes(m[1])) {
      failures.push({ file: 'server/src/config.ts', line: i + 1, rule: 'env-var', message: `config variable missing from README table: ${m[1]}` })
    }
  })
}

/** docs/AUDIT.md: R01–R14 once each, linked paths exist; TODO.md Evidence index has no Pending. Skipped when the audit is absent. */
async function checkAudit(root, failures) {
  const audit = await readFile(path.join(root, 'docs/AUDIT.md'), 'utf8').catch(() => null)
  if (audit === null) return
  const counts = new Map()
  const lines = audit.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => /^##\s+Verdicts\s*$/.test(l))
  if (start < 0) failures.push({ file: 'docs/AUDIT.md', line: 1, rule: 'audit', message: 'missing section "Verdicts"' })
  for (let i = start + 1; start >= 0 && i < lines.length && !/^#{1,6}\s/.test(lines[i]); i++) {
    if (!lines[i].startsWith('|')) continue
    const c = cells(lines[i])
    if (/^R\d{2}$/.test(c[0])) {
      counts.set(c[0], (counts.get(c[0]) ?? 0) + 1)
      if (!c[1] || !c[2]) failures.push({ file: 'docs/AUDIT.md', line: i + 1, rule: 'audit', message: `${c[0]} needs a verdict and evidence` })
      for (const m of c[2]?.matchAll(/`((?:server|e2e|docs|scripts|web)\/[^`\s]+)`/g) ?? []) {
        if (!(await existsExact(root, m[1].replace(/\/$/, '')))) failures.push({ file: 'docs/AUDIT.md', line: i + 1, rule: 'audit', message: `${c[0]} evidence path missing: ${m[1]}` })
      }
    }
  }
  for (let n = 1; n <= 14; n++) {
    const id = `R${String(n).padStart(2, '0')}`
    if (counts.get(id) !== 1) failures.push({ file: 'docs/AUDIT.md', line: start + 1, rule: 'audit', message: `${id} must appear exactly once in Verdicts (found ${counts.get(id) ?? 0})` })
  }
  const todo = await readFile(path.join(root, 'TODO.md'), 'utf8').catch(() => '')
  const tl = todo.replace(/\r\n/g, '\n').split('\n')
  const ts = tl.findIndex((l) => /^##\s+Evidence index\s*$/.test(l))
  for (let i = ts + 1; ts >= 0 && i < tl.length && !/^#{1,6}\s/.test(tl[i]); i++) {
    if (tl[i].startsWith('|') && /\bPending\b/.test(tl[i])) failures.push({ file: 'TODO.md', line: i + 1, rule: 'audit', message: 'Evidence index row still says Pending' })
  }
}

/**
 * @param {string} root repository root
 * @returns {Promise<{ failures: {file:string,line:number,rule:string,message:string}[], files: number, links: number }>}
 */
export async function checkDocs(root) {
  const failures = []
  const info = await stat(root).catch(() => null)
  if (!info?.isDirectory()) throw new Error(`root not found: ${root}`)
  const files = []
  for (const f of ROOT_DOCS) if (await existsExact(root, f)) files.push(path.join(root, f))
  files.push(...(await listMarkdown(path.join(root, 'docs'))))
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8').catch(() => '{"scripts":{}}'))
  const scripts = new Set(Object.keys(pkg.scripts ?? {}))
  const slugCache = new Map()
  const slugsOf = async (abs) => {
    if (!slugCache.has(abs)) slugCache.set(abs, headingSlugs(await readFile(abs, 'utf8')))
    return slugCache.get(abs)
  }
  let linkCount = 0
  for (const abs of files) {
    const rel = path.relative(root, abs).split(path.sep).join('/')
    const text = await readFile(abs, 'utf8')
    if (LEAK.test(text)) {
      const line = text.replace(/\r\n/g, '\n').split('\n').findIndex((l) => LEAK.test(l)) + 1
      if (rel === 'README.md' || rel.startsWith('docs/')) failures.push({ file: rel, line, rule: 'path-leak', message: 'host path or key-like string' })
    }
    for (const { line, target } of extractLinks(text)) {
      linkCount++
      if (/^(https?:|mailto:)/i.test(target) || target.startsWith('/')) continue
      const [pathPart, frag] = target.split('#')
      const cleanPath = pathPart.split('?')[0]
      let targetAbs = abs
      if (cleanPath) {
        targetAbs = path.resolve(path.dirname(abs), decodeURIComponent(cleanPath))
        const relTarget = path.relative(root, targetAbs).split(path.sep).join('/')
        if (relTarget.startsWith('..') || !(await existsExact(root, relTarget))) {
          failures.push({ file: rel, line, rule: 'link', message: `broken link: ${target}` })
          continue
        }
      }
      if (frag && targetAbs.endsWith('.md')) {
        if (!(await slugsOf(targetAbs)).has(decodeURIComponent(frag))) failures.push({ file: rel, line, rule: 'anchor', message: `anchor not found: ${target}` })
      }
    }
    if (!rel.startsWith('docs/backlog/')) {
      for (const { line, script } of extractNpmCommands(text)) {
        if (!scripts.has(script)) failures.push({ file: rel, line, rule: 'npm-script', message: `unknown npm script: ${script}` })
      }
    }
  }
  const readmeAbs = path.join(root, 'README.md')
  if (files.includes(readmeAbs)) {
    const readme = await readFile(readmeAbs, 'utf8')
    await checkR12(root, readme, failures, slugCache)
    await checkEnvVars(root, readme, failures)
  }
  await checkAudit(root, failures)
  failures.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule))
  return { failures, files: files.length, links: linkCount }
}

export const formatFailure = (f) => `${f.file}:${f.line}: [${f.rule}] ${f.message}`

async function main(argv) {
  const i = argv.indexOf('--root')
  const root = path.resolve(i >= 0 ? argv[i + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'))
  let result
  try {
    result = await checkDocs(root)
  } catch (e) {
    console.error(`docs:check: ${e.message}`)
    return 2
  }
  for (const f of result.failures) console.error(formatFailure(f))
  console.log(`docs:check: ${result.files} files, ${result.links} links, ${result.failures.length} failures`)
  return result.failures.length ? 1 : 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
