/**
 * A path as this mod wrote it. Claude Code hands it on as the system it runs on spells
 * it: Windows puts a drive in front of `/home/me`, Linux a folder in front of `C:/Users`.
 */
export function plain(path: string) {
  const slashed = path.replaceAll('\\', '/')
  return /[A-Z]:\/(?:Users|Tools)\b.*$/.exec(slashed)?.[0] ?? slashed.replace(/^[A-Z]:(?=\/)/, '')
}

/** Everything agy has permissions for. */
export const EVERYTHING = ['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)']

// What agy does with a message, one thing after the other.
type Move = { update: object } | { both: string[] } | { ask: { toolCallId: string }; yes?: Move[]; no?: Move[]; trigger?: string; detail?: string } | { fail: object } | { exit: number; stderr?: string } | { wait: true }
const update = (sessionUpdate: string, more: object): Move => ({ update: { sessionUpdate, ...more } })
export const say = (text: string, messageId = 'step-1') => update('agent_message_chunk', { content: { type: 'text', text }, messageId })
export const think = (text: string) => update('agent_thought_chunk', { content: { type: 'text', text } })
/** A step as it begins, and what is new about it later. */
export const step = (toolCallId: string, more: object) => update('tool_call', { toolCallId, ...more })
export const news = (toolCallId: string, more: object) => update('tool_call_update', { toolCallId, ...more })
/** A question about a step, and what comes after a yes or a no. */
export const ask = (toolCallId: string, yes: Move[] = [], no: Move[] = [], trigger?: string, detail?: string): Move => ({ ask: { toolCallId }, yes, no, trigger, detail })
export const command = (CommandLine: string, status = 'pending') => ({ name: 'run_command', kind: 'execute', status, title: CommandLine, rawInput: { CommandLine, WaitMsBeforeAsync: 500 } })
export const ran = (output: string, exit_code = 0) => ({ status: 'completed', rawOutput: { output, exit_code } })
/** Asks about several steps, and begins none before all are answered. */
export const askTogether = (...both: string[]): Move => ({ both })
/** Goes on only once another message has come. */
export const WAIT: Move = { wait: true }

/** Plays agy over ACP: it answers what the mod asks, and does what `rounds` say with each message. */
export function fakeAgy(on: any, { isLate = false, models = ['gemini-4-neon-xhigh', 'gemini-4-neon-low', 'gemini-helium-high', 'gemini-helium-medium', 'gemini-helium-low'], modes = ['default', 'accept-edits', 'auto', 'plan'], rounds = [] as Move[][], usual = [say('hello')] as Move[], refuses = {} as Record<string, object>, isOld = false } = {}) {
  const seen = { argv: [] as string[], cwd: '', hooks: undefined as any, hooksAt: '', starts: 0, sent: [] as { method: string; params: any }[], tasks: [] as string[], answers: [] as string[], ends: 0, closes: 0, get task() { return seen.tasks.at(-1) ?? '' }, get model() { return seen.of('session/set_model').at(-1)?.modelId }, get mode() { return seen.of('session/set_mode').at(-1)?.modeId ?? 'default' }, written: new Map<string, string>(), get settings() { return seen.argv.includes('--cli_dir_name') ? JSON.parse(seen.written.get(`${seen.argv[seen.argv.indexOf('--cli_dir_name') + 1]}`)!) : undefined }, of: (method: string) => seen.sent.filter(each => each.method === method).map(each => each.params) }
  let out: object[] = []
  let readers: ((piece: object) => void)[] = []
  let open: number[] = []
  let moves: Move[] = []
  let isWaiting = false
  let question: { id: string; yes: Move[]; no: Move[] } | undefined
  let together: Record<string, string> = {}
  let asked = 0
  const piece = (value: object) => (readers.length ? readers.shift()!({ value }) : void out.push(value))
  const write = (message: object) => piece({ stream: 'stdout', text: `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n` })
  function play() {
    while (!question && !isWaiting) {
      const move = moves.shift()
      if (!move) {
        for (const id of open) write({ id, result: { stopReason: 'end_turn' } })
        open = []
        return
      }
      if ('update' in move) write({ method: 'session/update', params: { sessionId: 'c-1', update: move.update } })
      else if ('wait' in move) isWaiting = true
      else if ('both' in move) {
        isWaiting = true
        for (const toolCallId of move.both) {
          together[`b-${toolCallId}`] = ''
          write({ id: `b-${toolCallId}`, method: 'session/request_permission', params: { sessionId: 'c-1', toolCall: { toolCallId }, options: [{ optionId: 'y', kind: 'allow_once' }, { optionId: 'n', kind: 'reject_once' }] } })
        }
      }
      else if ('ask' in move) {
        question = { id: `q${++asked}`, yes: move.yes ?? [], no: move.no ?? [] }
        write({ id: question.id, method: 'session/request_permission', params: { sessionId: 'c-1', toolCall: move.ask, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }, { optionId: 'a', name: 'Always', kind: 'allow_always' }, { optionId: 'n', name: 'Deny', kind: 'reject_once' }], ...(move.trigger && { _meta: { antigravity: { autoReview: { decision: 'escalated', mode: 'auto', trigger: { type: move.trigger, detail: move.detail } } } } }) } })
      } else if ('fail' in move) {
        for (const id of open) write({ id, error: move.fail })
        open = []
        moves = []
        return
      } else {
        if (move.stderr) piece({ stream: 'stderr', text: move.stderr })
        piece({ exit: { code: move.exit } })
        return
      }
    }
  }
  on('fs.write', (_: unknown, e: any) => {
    const [, name] = /\/\.gemini\/antigravity-cli\/(.+)\/settings\.json$/.exec(plain(e.path)) ?? []
    if (name) seen.written.set(name, e.text ?? e.content)
    if (/\/not-part-of-the-project\/\.agents\/hooks\.json$/.test(plain(e.path))) Object.assign(seen, { hooks: JSON.parse(e.text ?? e.content), hooksAt: plain(e.path) })
    return { value: undefined }
  })
  on('process.open', (_: unknown, e: any) => {
    Object.assign(seen, { argv: [...e.argv], cwd: plain(e.cwd ?? ''), starts: seen.starts + 1 })
    out = []; readers = []; open = []; moves = []; isWaiting = false; question = undefined
    return { value: { token: 'agy', pid: 1 } }
  })
  on('process.send', (_: unknown, e: any) => {
    for (const line of e.text.trim().split('\n')) {
      const { id, method, params, result } = JSON.parse(line)
      if (method === undefined) {
        const { optionId } = result.outcome
        seen.answers.push(optionId ?? result.outcome.outcome)
        if (id in together) {
          together[id] = optionId
          if (Object.values(together).some(answer => !answer)) continue
          for (const [key, answer] of Object.entries(together)) write({ method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: key.slice(2), ...(answer === 'y' ? ran(`did ${key.slice(2)}`) : { status: 'failed' }) } } })
          together = {}
          isWaiting = false
          play()
          continue
        }
        if (question?.id !== id) continue
        // After a no, the real agy ends the job at once.
        moves = optionId === 'y' || optionId === 'a' ? [...question!.yes, ...moves] : [...question!.no]
        question = undefined
        play()
        continue
      }
      seen.sent.push({ method, params })
      if (isOld) piece({ exit: { code: 2 } })
      else if (refuses[method]) write({ id, error: refuses[method] })
      else if (method === 'initialize') write({ id, result: { protocolVersion: 1 } })
      else if (method === 'session/new' || method === 'session/resume') write({ id, result: { ...(method === 'session/new' && { sessionId: 'c-1' }), models: { currentModelId: models[0], availableModels: models.map(modelId => ({ modelId })) }, modes: { currentModeId: 'default', availableModes: modes.map(id => ({ id })) } } })
      else if (method === 'session/prompt') {
        seen.tasks.push(params.prompt[0].text)
        const isNew = !open.length
        open.push(id)
        if (isNew) moves = [...(rounds.shift() ?? usual)]
        else if (!isWaiting) continue
        isWaiting = false
        play()
      } else write({ id, result: {} })
    }
    return { value: undefined }
  })
  on('process.read', () => (out.length ? { value: out.shift() } : new Promise(resolve => readers.push(resolve))))
  on('process.end', () => {
    seen.ends++
    piece({ exit: { code: 0 } })
    return { value: undefined }
  })
  on('process.close', () => (seen.closes++, { value: undefined }))
  // Time stands still, but for the short wait of steps for each other, and with `isLate` for the signs of life.
  on('clock.after', (_: unknown, e: any) => (e.ms === 2000 || (isLate && e.ms === 30_000) ? { value: undefined } : new Promise(() => {})))
  return seen
}
