/** Loaded for every server and smoke test file through vitest setupFiles: removes the file's temp folders when it ends. */
import { afterAll } from 'vitest'
import { removeTrackedTempDirs } from '../tempDirs.js'

afterAll(() => removeTrackedTempDirs())
