import type { Register } from 'claude-code'

// Plays the main Claude, so that the tests need no account and cost nothing. The first
// message is a list of turns. Each turn is a list of tool calls, pauses ({ "sleep": 2 })
// and agents started as Claude Code starts its own ({ "spawn": { … } }).
export const register: Register = on => {
  let turns: any[] | undefined
  let turn = -1
  let at = 0
  let agent = 'none'

  on('turn.start', ($, e, next) => {
    if (e.agentId) agent = e.agentId
    else {
      turns ??= JSON.parse(e.text)
      turn++
      at = 0
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e)
    let todo = turns?.[turn]?.[at++]
    while (todo?.sleep || todo?.spawn) {
      if (todo.spawn) await $.agent.spawn(todo.spawn)
      else await $.clock.sleep(todo.sleep * 1000)
      todo = turns?.[turn]?.[at++]
    }
    const base = { turnId: e.turnId, index: e.index, usage: null }
    if (!todo) {
      yield { kind: 'text', index: 0, text: 'TURN DONE' }
      yield { kind: 'stop', stopReason: 'end_turn', usage: null }
      return { ...base, answer: 'TURN DONE', toolUses: [], stopReason: 'end_turn' }
    }
    const json = JSON.stringify(todo.input).replaceAll('$AGENT', agent)
    yield { kind: 'tool', index: 0, id: `toolu_${crypto.randomUUID().replaceAll('-', '')}`, name: todo.tool }
    yield { kind: 'input', index: 0, json }
    yield { kind: 'stop', stopReason: 'tool_use', usage: null }
    return { ...base, answer: '', toolUses: [{ name: todo.tool, input: JSON.parse(json) }], stopReason: 'tool_use' }
  })
}
