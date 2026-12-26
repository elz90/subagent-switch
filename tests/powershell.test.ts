// On Windows, Claude Code judges Gemini's commands as what Claude would type in Git Bash.
import { expect, test } from 'claude-code/testing'

import { asBash, namesOf } from '../hooks/powershell'

const PLAIN: [string, string][] = [
  ['Get-ChildItem -Recurse -Filter *.ts | Select-Object -First 5', 'ls *.ts | head 5'],
  ['cd src; Get-Content "a b.txt" -Tail 3', "cd src; cat 'a b.txt' 3"],
  ["Select-String -Pattern 'a|b; c' *.md 2>$null", "grep 'a|b; c' *.md"],
  ['git log --oneline -5 && git status', 'git log --oneline -5 && git status'],
  ["Remove-Item -Recurse -Force 'C:\\data'", 'rm -rf C:/data'],
  ['del a.txt,b.txt', 'rm a.txt b.txt'],
  ["Set-Content a.md @'\nit's git push\n'@\r\nGet-Date", "tee a.md '\nit'\\''s git push\n'; date"],
  ['findstr /s /n "foo bar" *.ts', "grep 'foo bar' *.ts"],
  ['npm.cmd test *> $null; git status', 'npm test; git status'],
  ['Get-Content \\\\server\\share\\x', 'cat //server/share/x'],
  ['Get-ChildItem # list them\nGet-Date', 'ls; date'],
  ['constructor x', 'constructor x'],
  ['Get-ChildItem -Path C:\\shop -Recurse -File | Select-Object -ExpandProperty FullName', 'ls C:/shop | head FullName'],
  ['Get-ChildItem -Recurse -File C:\\shop | Select-Object FullName, Length | Format-Table -AutoSize', 'ls C:/shop | head FullName Length | cat'],
  // A filter that only compares.
  ["gci -Recurse | Where-Object { $_.Length -gt 5kb -and $_.Name -notlike '*.min.js' } | Sort-Object Length", 'ls | grep | sort Length'],
  ['ls | ?{$_.FullName -notmatch "node_modules"} | Measure-Object', 'ls | grep | wc'],
  ['ls | where -FilterScript { !$_.PSIsContainer -or $_.Extension -in ".ts", ".js" }', 'ls | grep'],
  ["ls | Where-Object { $_.Name -eq '; Remove-Item x' }", 'ls | grep'],
  // These programs of Windows' write files.
  ['sort.exe /O b.txt a.txt', 'tee /O b.txt a.txt'],
  ['expand a.cab b.txt', 'cp a.cab b.txt'],
  // None of these can hide a file, an option or a command.
  ['Get-Content -Path:.env', 'cat .env'],
  ["Get-Content .\\sub\\..\\.e'nv'", 'cat ./sub/../.env'],
  ["rg '--pre' 'evil.bat' x", 'rg --pre evil.bat x'],
  ['echo "a\\"; Remove-Item x; echo \\"b"', 'echo a/; rm x; echo /b'],
  ['Get-Content "a\u201c; Remove-Item x; Get-Content \u201db"', 'cat a; rm x; cat b'],
  ["Get-ChildItem # '\nRemove-Item x # '", 'ls; rm x'],
  ["echo 'ls | ? { $_.Name -eq '; Remove-Item x; echo ' }'", "echo 'ls | ? { $_.Name -eq '; rm x; echo ' }'"],
]
const ODD: [string, string][] = [
  ['if ($true) { git push }', "'if'; '$true'; git push"],
  ['& git push', 'git push'],
  ['Get-Date > .env', 'date > .env'],
  ['Re`move-Item x', 'rm x'],
  ['Get-ChildItem Env:', 'ls Env:'],
  ['$env:CI = 1; npm test', "'$env:CI' = 1; npm test"],
  ['echo "now: $(git push) ok"', "echo 'now: $(git push) ok'; git push"],
  ["Get-Content 'a", "cat ''\\''a'"],
  ['git log --% x', 'git log --% x'],
  ['', ''],
  // More than a comparison.
  ['ls | Where-Object { Remove-Item $_ }', "ls | grep; rm '$_'"],
  ['ls | Where-Object { $_.Length -gt 5; Remove-Item x }', "ls | grep; '$_.Length' -gt 5; rm x"],
  ['ls | Where-Object { $_.Name -eq "$(git push)" }', "ls | grep; '$_.Name' -eq '$(git push)'; git push"],
  ['ls | Where-Object { $_.Name -like \u2018a\u2019; Remove-Item x; \u2018b\u2019 }', "ls | grep; '$_.Name' -like a; rm x; b"],
  ['ls | Where-Object { $_.Delete() }', "ls | grep; '$_.Delete'"],
  ['ls | ForEach-Object { $_.Name }', "ls | ForEach-Object; '$_.Name'"],
]
for (const [cases, isPlain] of [[PLAIN, true], [ODD, false]] as const) {
  for (const [line, text] of cases) {
    test(`${isPlain ? 'known' : 'only PowerShell knows what it does'}: ${line.replaceAll('\n', '⏎')}`, () => {
      const said = asBash(line)
      expect([said.text, said.isPlain]).toEqual([text, isPlain])
    })
  }
}

test('a command has the same names, whichever of them is asked about', () => {
  expect(namesOf('Remove-Item').sort()).toEqual([...new Set([...namesOf('rm'), 'Remove-Item'])].sort())
  expect(namesOf('git')).toEqual(['git'])
})

test('a huge command takes no time', () => {
  for (const line of [`Get-Content ${"'a'".repeat(9999)}"${'x '.repeat(9999)}`, `${'"$('.repeat(300)}${')"'.repeat(300)}`, `"${'`"'.repeat(9999)}`]) expect(asBash(line).text.length).toBeGreaterThan(300)
})
