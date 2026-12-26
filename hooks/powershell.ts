// On Windows, Gemini's commands run in PowerShell. Claude mostly works in Git Bash there, and
// the person's rules are written for that. So a command is put the way Claude would type it.
// Then Claude Code can judge it, and a rule about `rm` is also one about `Remove-Item`.

/** What PowerShell calls differently, by the name in Bash. */
const TWINS = new Map(
  Object.entries({
    cat: 'cat Get-Content gc type Format-Table ft Format-List fl Format-Wide fw Out-String Out-Null',
    cd: 'cd Set-Location sl chdir Push-Location pushd',
    // On Windows, `expand` unpacks files. In Bash, a program of that name only prints.
    cp: 'cp Copy-Item cpi copy expand',
    curl: 'curl wget Invoke-WebRequest iwr Invoke-RestMethod irm',
    date: 'Get-Date',
    echo: 'echo Write-Output write Write-Host',
    grep: 'Select-String sls findstr Where-Object where ?',
    head: 'Select-Object select',
    ls: 'ls Get-ChildItem gci dir Get-Item gi Get-ItemProperty gp Test-Path Resolve-Path rvpa tree',
    mkdir: 'mkdir md',
    mv: 'mv Move-Item mi move Rename-Item rni ren',
    pwd: 'pwd Get-Location gl',
    rm: 'rm rmdir Remove-Item ri del erase rd',
    sha256sum: 'Get-FileHash',
    sort: 'sort Sort-Object Group-Object group',
    tee: 'tee Tee-Object Set-Content sc Add-Content ac Clear-Content clc Out-File New-Item ni',
    wc: 'Measure-Object measure',
    which: 'Get-Command gcm',
  }).flatMap(([name, others]) => others.split(' ').map((other): [string, string] => [other.toLowerCase(), name])),
)
/** The name in Bash for a name in PowerShell, or the same name. */
export const twinOf = (name: string) => TWINS.get(name.toLowerCase()) ?? name

/** Every name that a command has in PowerShell, by any of them. */
export const namesOf = (name: string) => [...new Set([name, twinOf(name), ...[...TWINS].filter(([, twin]) => twin === twinOf(name)).map(([each]) => each)])]

// `2>$null` and the like hide or join messages, and change nothing.
const SILENCED = /\s[*1-6]?>\s?(?:\$null|&1)(?![\w:])/g
// Strings in quotes, for which curly ones are as good as plain ones, and other pieces that
// belong together. Then a comment, which only counts at the start of a word.
const TOKEN =
  /@'[^\S\n]*\n[\s\S]*?\n'@|@"[^\S\n]*\n[\s\S]*?\n"@|['\u2018-\u201b](?:[^'\u2018-\u201b]|['\u2018-\u201b]{2})*['\u2018-\u201b]|["\u201c-\u201e](?:[^"`\u201c-\u201e]|`[\s\S]|["\u201c-\u201e]{2})*["\u201c-\u201e]|`[\s\S]|&&|\|\||>>|[\s\S]/y
const COMMENT = /#[^\n]*|<#[\s\S]*?(?:#>|$)/y
const DOUBLE = /["\u201c-\u201e]/
// These look like files, but aren't: `Env:PATH`, or the registry.
const OTHER_DRIVE = /^(?:env|variable|function|alias|cert|wsman|registry|hk\w+):/i
// A filter only compares, as long as there's nothing else in its braces than values of the things
// it goes through and plain ones: `Where-Object { $_.Length -gt 5kb -and $_.Name -like '*.ts' }`.
const FILTERS = /^(?:where(?:-object)?|\?)(?: -filterscript)?$/i
const FIELD = String.raw`\$_(?:\.[a-z]\w*)*`
const VALUE = String.raw`(?:-?\d+(?:\.\d+)?(?:[kmgtp]b)?|'[^'\u2018-\u201b\n]*'|"[^"$\x60\u201c-\u201e\n]*"|\$(?:true|false|null))`
const COMPARISON = String.raw`(?:${FIELD}\s+-[ci]?(?:eq|ne|[gl][te]|(?:not)?(?:like|match|contains|in))\s+${VALUE}(?:\s*,\s*${VALUE})*|(?:-not\s+|!\s*)?${FIELD})`
const COMPARISONS = new RegExp(String.raw`\{\s*${COMPARISON}(?:\s+-(?:and|or)\s+${COMPARISON})*\s*\}`, 'iy')
const RESERVED = /^(?:if|then|elif|else|fi|for|in|while|until|do|done|case|esac|select|function|time|coproc|!|\[\[|\]\])$/

const quote = (word: string) => (/^(?:[\w@%+=:,./~*?[\]!-]+|>>?)$/.test(word) && !RESERVED.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)

/** One command as Claude would type it, from its words. */
function translate([first = '', ...words]: string[]) {
  // `sort` is PowerShell's own, but `sort.exe` is a program of Windows' that can write a file.
  const isWriter = /^sort\.exe$/i.test(first) && words.some(word => /^[/-]o/i.test(word))
  const name = isWriter ? 'tee' : first.replace(/\.(?:exe|cmd|bat)$/i, '')
  const line = (all: string[]) => all.map(word => quote(word.replaceAll('\\', '/'))).join(' ')
  if (!TWINS.has(name.toLowerCase())) return line([name, ...words])
  // `-Path:a.txt` names a file as well. PowerShell's other options mean nothing in Bash.
  const hasSwitches = /^(?:findstr|tree)$/i.test(name)
  const rest = words.flatMap(word => /^-[\w-]+:([\s\S]+)$/.exec(word)?.[1] ?? (word.startsWith('-') || (hasSwitches && word.startsWith('/')) ? [] : word))
  const isWhole = twinOf(name) === 'rm' && words.some(word => /^-r/i.test(word))
  return line([twinOf(name), ...(isWhole ? ['-rf'] : []), ...rest])
}

/**
 * What Claude would type in Git Bash for a PowerShell command. Where only PowerShell itself
 * can work out what the command does, as with a variable in it, `isPlain` is false. Then the
 * text is good enough to find something banned in it, but not to call the command harmless.
 */
export function asBash(command: string): { parts: string[]; text: string; isPlain: boolean } {
  const line = command.replaceAll('\r\n', '\n').replace(SILENCED, '')
  const parts = [{ before: '', words: [] as string[] }]
  const inStrings: string[] = []
  let word: string | undefined
  let isPlain = true
  const endWord = () => {
    if (word === undefined) return
    if (OTHER_DRIVE.test(word) || word === '--%') isPlain = false
    parts.at(-1)!.words.push(word)
    word = undefined
  }
  for (let at = 0, token = ''; at < line.length; at += token.length) {
    COMMENT.lastIndex = TOKEN.lastIndex = COMPARISONS.lastIndex = at
    const comment = word === undefined && COMMENT.exec(line)?.[0]
    const isFilter = line.charAt(at) === '{' && FILTERS.test([...parts.at(-1)!.words, word ?? ''].join(' ').trim())
    const comparisons = isFilter && COMPARISONS.exec(line)?.[0]
    token = comment || comparisons || TOKEN.exec(line)![0]
    if (comparisons) endWord()
    if (comment || comparisons) continue
    const first = token.charAt(0)
    if (/[;|&(){}\n]/.test(first)) {
      endWord()
      if (/[(){}]/.test(first) || token === '&') isPlain = false
      const before = /^(?:\|\|?|&&)$/.test(token) ? token : ';'
      const last = parts.at(-1)!
      if (last.words.length) parts.push({ before, words: [] })
      else if (before !== ';') last.before = before
    } else if (/[\s,]/.test(first)) {
      endWord()
    } else if (first === '>') {
      isPlain = false
      endWord()
      parts.at(-1)!.words.push(token)
    } else if (token.length > 1 && first !== '`') {
      const ends = first === '@' ? 2 : 1
      // In double quotes, PowerShell fills in variables, and runs what is in `$(…)`.
      if (DOUBLE.test(token.charAt(ends - 1))) {
        if (/[$`]/.test(token)) isPlain = false
        for (const [, inner = ''] of token.matchAll(/\$\(([\s\S]*)\)/g)) inStrings.push(...asBash(inner).parts)
      }
      word = (word ?? '') + token.slice(ends, -ends).replace(/(['"\u2018-\u201e])['"\u2018-\u201e]/g, '$1')
    } else {
      // Variables, escapes, and quotes left open. Long dashes count as plain ones.
      if (/[`$'"<@#\u2010-\u201f]/.test(first)) isPlain = false
      word = (word ?? '') + (first === '`' ? token.slice(1) : token)
    }
  }
  endWord()
  const all = [...parts.filter(({ words }) => words.length).map(({ before, words }) => ({ before, text: translate(words) })), ...inStrings.map(text => ({ before: ';', text }))]
  return {
    parts: all.map(({ text }) => text),
    text: all.map(({ before, text }, i) => (i ? `${before === ';' ? '' : ' '}${before} ${text}` : text)).join(''),
    isPlain: isPlain && all.length > 0,
  }
}
