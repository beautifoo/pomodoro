// Packs the Pi extension as npm publishes it, and runs /pomodoro in the Pi program with that package. The tests in
// packages/pi/tests check what the extension does. This script checks that Pi can load the package.
// There is no login. Thus, if the extension does not answer /pomodoro, Pi has no model for the text and stops with an
// error.
// Usage: bun scripts/pi-smoke.ts
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { $ } from 'bun'

const pi = resolve('packages/pi/node_modules/@earendil-works/pi-coding-agent')
const { version, bin } = await Bun.file(`${pi}/package.json`).json()
// The path of Node itself. The `node` of a version manager possibly does not work with a different home folder.
const node = (await $`node -p process.execPath`.text()).trim()

const home = await mkdtemp(join(tmpdir(), 'pi-smoke-'))
await $`npm pack --silent --pack-destination ${home}`.cwd('packages/pi').quiet()
await $`tar -xzf ${home}/*.tgz -C ${home}`
const child = Bun.spawn(
	[
		node,
		join(pi, bin.pi),
		...['-p', '--no-session', '-ne', '-nc'],
		...['-e', join(home, 'package'), '/pomodoro'],
	],
	{
		cwd: home,
		// No login and no settings of the person who runs the script.
		env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: home },
		stdout: 'ignore',
		stderr: 'pipe',
		timeout: 60_000,
	},
)
const stderr = await new Response(child.stderr).text()
const exitCode = await child.exited
await rm(home, { recursive: true })
// If a handler of an extension throws, Pi writes the error and its exit code stays 0.
if (exitCode !== 0 || stderr.includes('Extension error'))
	throw new Error(
		`Pi ${version} did not run /pomodoro (${exitCode}): ${stderr}`,
	)
console.log(`Pi ${version} loaded the packed extension and ran /pomodoro.`)
