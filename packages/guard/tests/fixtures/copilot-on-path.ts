// Vitest setup: every test file starts with a Copilot of the verified version.
// Not package.ts: it loads the guard, and a test that mocks node:fs must
// load that itself.
import { VERIFIED } from '../../src/agent-version.ts'
import { useCopilot } from './fake-copilot.ts'

useCopilot(`echo "GitHub Copilot CLI ${VERIFIED.copilot}."`)
