import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import { LANGUAGES, type Language, languageOf, messages } from './messages'

// A Mac where `defaults` prints `output` for the preferred languages. All other commands print an empty string.
const mac =
	(output: string) =>
	async (argv: readonly string[]): Promise<string> =>
		argv.join(' ') === 'defaults read -g AppleLanguages' ? output : ''

test.each([
	['  Italiano ', 'it'],
	['GERMAN', 'de'],
	['français', 'fr'],
	['Español', 'es'],
	['pt-BR', 'pt'],
	['русский', 'ru'],
	['中文', 'zh'],
	['Brazilian Portuguese', 'pt'], // the first name of one of the 8 languages
	['Chinese (Simplified)', 'zh'],
	['Write it in French', 'fr'], // "it" is also the code of Italian
	['Responde en español', 'es'], // "en" is also the code of English
	['japanese', 'en'], // a setting that is not one of the 8 languages
] as const)(
	"Claude Code's setting %p comes before the Mac's language",
	async (setting, language) => {
		expect(
			await languageOf(setting, mac('(\n    "zh-Hans-CH",\n    "en-US"\n)')),
		).toBe(language)
	},
)

// `defaults` puts quotation marks only around a code that has a character that is not a letter.
test.each([
	[undefined, '(\n    "zh-Hans-CH",\n    "en-US"\n)', 'zh'],
	[undefined, '(\n    it,\n    "en-US"\n)', 'it'],
	[undefined, '(\n    de\n)', 'de'],
	['', '(\n    "fr-CH"\n)', 'fr'], // an empty string is the same as no setting
	[42, '(\n    es\n)', 'es'], // a value that is not a string is also the same as no setting
	[undefined, '(\n    ja\n)', 'en'],
	[undefined, 'garbage', 'en'],
] as const)(
	"without a setting (%p), the Mac's first language decides: %p",
	async (setting, output, language) => {
		expect(await languageOf(setting, mac(output))).toBe(language)
	},
)

// On a platform that is not macOS, or when `defaults` fails, `run` rejects.
test.each([
	['Deutsch', 'de'],
	[undefined, 'en'],
] as const)(
	"without the Mac's language, setting %p reads as %p",
	async (setting, language) => {
		expect(
			await languageOf(setting, async () => {
				throw new Error('ENOENT')
			}),
		).toBe(language)
	},
)

test('any setting and any Mac read as one of the 8 languages', async () => {
	await fc.assert(
		fc.asyncProperty(
			fc.anything(),
			// The output of `defaults` for a first code, a different string, or no command that it can run.
			fc.option(
				fc.oneof(
					fc.string().map((code) => `(\n    "${code}"\n)`),
					fc.string(),
				),
				{ nil: undefined },
			),
			async (setting, output) => {
				const run = async (argv: readonly string[]) => {
					if (output === undefined) throw new Error('ENOENT')
					return mac(output)(argv)
				}
				expect(LANGUAGES).toContain(await languageOf(setting, run))
			},
		),
	)
})

const DAY = {
	mark: '🍅 ',
	pomodoros: 3,
	yesterday: 2,
	longBreaks: 1,
	late: 2,
	longest: 75,
}

// One example of each message, in the given language.
const said = (language: Language) => {
	const text = messages[language]
	return [
		text.description,
		text.usage,
		text.today(DAY),
		text.noPomodoros,
		text.onABreak,
		text.count(3, 12),
		text.due(25),
		text.dueLong(100),
		text.alert(52),
		text.alertLong(100),
		text.quiet,
		text.quietOn,
		text.quietOff,
		text.notice,
		text.settings.sound.label,
		text.settings.sound.description,
		text.settings.emoji.label,
		text.settings.emoji.description,
		text.off(['x', 'y'], '/a/b.json'),
		text.notObject,
		text.notBoolean('sound'),
		text.unreadable('EISDIR'),
		text.notJson,
	]
}

test.each([...LANGUAGES])('%s says nothing undefined', (language) => {
	expect(said(language).join('\n')).not.toContain('undefined')
})

test.each([...LANGUAGES])('%s says nothing empty', (language) => {
	expect(said(language).filter((text) => text.trim() === '')).toEqual([])
})

// For each language, all the messages are different from the English messages.
test.each(LANGUAGES.filter((language) => language !== 'en'))(
	'%s says nothing as English says it',
	(language) => {
		const english = said('en')
		expect(
			said(language).filter((text, i) => {
				const [same] = english.slice(i, i + 1)
				return text === same
			}),
		).toEqual([])
	},
)

describe('English reads as it always has', () => {
	const { en } = messages

	test('the count', () => {
		expect(en.count(3, 12)).toBe('3 of 4 · 12/25m')
	})

	test("today's tally", () => {
		expect(en.today(DAY)).toBe(
			'Today: 🍅 3 pomodoros (yesterday 2), 1 long break, 2 late breaks, longest 75m',
		)
	})

	test('quiet on', () => {
		expect(en.quietOn).toBe(
			'Quiet is on: there are no alerts or check-ins. Quiet stops after 109 minutes, when you run /pomodoro quiet again, or when you lock the screen or close the lid for 3 minutes. The count continues.',
		)
	})
})

// A count and a fraction.
test('Chinese and French read naturally', () => {
	const { zh, fr } = messages
	expect(zh.count(3, 12)).toBe('3/4 · 12/25分钟')
	expect(fr.today(DAY)).toEndWith(', record sans pause 75 min')
})

// The numbers 1 and 21 use `one`, 2 and 22 use `few`, and 5, 11 and 25 use `many`.
test('Russian has a form for one, a few and many', () => {
	const word = (minutes: number) => messages.ru.alert(minutes).split(' ')[1]
	expect(new Set([word(1), word(2), word(5)]).size).toBe(3)
	expect([word(21), word(22), word(11), word(25)]).toEqual([
		word(1),
		word(2),
		word(5),
		word(5),
	])
})
