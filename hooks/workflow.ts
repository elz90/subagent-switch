import type { EngineInterface } from 'claude-code'

import { agents, defaultType, places, pluginFolders, projectFolders, typeOf } from './config'

const WF_MARKER = '/* subagent-switch-wf-v1 */'
const WF_BODY = '/* subagent-switch-wf-body */'
const WF_END = '\n  })();\n})(agent);\n'
// Gemini can think for a long time without a word, so its agents get an hour.
const WF_STALL_MS = 3_600_000

function skipTrivia(src: string, i: number) {
  while (i < src.length) {
    const c = src[i]!
    if (/\s/.test(c)) { i++; continue }
    if (c === '/' && src[i + 1] === '/') { const n = src.indexOf('\n', i + 2); i = n < 0 ? src.length : n + 1; continue }
    if (c === '/' && src[i + 1] === '*') { const n = src.indexOf('*/', i + 2); i = n < 0 ? src.length : n + 2; continue }
    break
  }
  return i
}

/** End index of a leading `export const meta = { ... }` statement, or 0 if absent. */
function findMetaEnd(src: string) {
  let i = skipTrivia(src, 0)
  for (const tok of ['export', 'const', 'meta', '=']) {
    if (!src.startsWith(tok, i)) return 0
    if (/[a-z]/.test(tok) && /[A-Za-z0-9_$]/.test(src[i + tok.length] ?? '')) return 0
    i = skipTrivia(src, i + tok.length)
  }
  if (src[i] !== '{') return 0
  const stack: ('block' | 'expr')[] = ['block']
  i++
  let inTemplate = false
  while (i < src.length && stack.length) {
    if (inTemplate) {
      const c = src[i]
      if (c === '\\') { i += 2; continue }
      if (c === '`') { inTemplate = false; i++; continue }
      if (c === '$' && src[i + 1] === '{') { stack.push('expr'); inTemplate = false; i += 2; continue }
      i++
      continue
    }
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { const n = src.indexOf('\n', i + 2); i = n < 0 ? src.length : n + 1; continue }
    if (c === '/' && src[i + 1] === '*') { const n = src.indexOf('*/', i + 2); i = n < 0 ? src.length : n + 2; continue }
    if (c === "'" || c === '"') {
      i++
      while (i < src.length && src[i] !== c) i += src[i] === '\\' ? 2 : 1
      i++
      continue
    }
    if (c === '`') { inTemplate = true; i++; continue }
    if (c === '{') { stack.push('block'); i++; continue }
    if (c === '}') {
      const top = stack.pop()
      i++
      if (top === 'expr') inTemplate = true
      continue
    }
    i++
  }
  if (stack.length) return 0
  let s = i
  while (s < src.length && (src[s] === ' ' || src[s] === '\t')) s++
  return src[s] === ';' ? s + 1 : i
}

/**
 * Makes every agent of a workflow script a Gemini one, by putting a stand-in for the
 * script's `agent` function in front of it. The stand-in also does what Claude Code
 * does for its own agents: it checks a `schema`, asks again if the answer doesn't fit,
 * and gives `null` for an agent that failed. `isolated` names the person's own agents
 * that work in a copy of the project.
 */
export function wrapWorkflow(src: string, isolated: string[] = []) {
  const end = findMetaEnd(src)
  const head = src.slice(0, end)
  const tail = src.slice(end)
  if (tail.replace(/^[;\s]*/, '').startsWith(WF_MARKER)) return src
  const ours = JSON.stringify(agents().map(typeOf))
  const prelude = `${WF_MARKER}
return await ((__raw) => {
  const __ours = new Set(${ours});
  const __def = ${JSON.stringify(defaultType())};
  const __isolated = new Set(${JSON.stringify(isolated)});
  const __tail = /(?:\\r?\\n)*\\[gemini-[^\\n\\]]+ · (\\w+)(?: · conversation [^\\n\\]]+)?\\]\\s*$/;
  const __why = /(?:^|\\n)(Gemini (?:run failed|did not finish):[^\\n]*)\\s*$/;
  const __hasEffort = /^\\s*(?:access:\\s*read-only[ \\t]*\\r?\\n)*\\s*effort:\\s*(?:low|medium|high|xhigh|max)\\b/i;
  const __eq = (a, b) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => __eq(v, b[i]));
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && __eq(a[k], b[k]));
  };
  const __typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  const __isType = (v, t) =>
    t === 'integer' ? typeof v === 'number' && Number.isInteger(v) :
    t === 'number' ? typeof v === 'number' && Number.isFinite(v) :
    __typeOf(v) === t;
  const __check = (v, s, p = '$') => {
    if (!s || typeof s !== 'object') return null;
    if (Array.isArray(s.allOf)) { for (const sub of s.allOf) { const e = __check(v, sub, p); if (e) return e; } }
    if (Array.isArray(s.anyOf) && !s.anyOf.some(sub => !__check(v, sub, p))) return p + ': did not match anyOf';
    if (Array.isArray(s.oneOf) && s.oneOf.filter(sub => !__check(v, sub, p)).length !== 1) return p + ': did not match oneOf';
    if ('const' in s && !__eq(v, s.const)) return p + ': must equal ' + JSON.stringify(s.const);
    if (Array.isArray(s.enum) && !s.enum.some(x => __eq(v, x))) return p + ': must be one of ' + JSON.stringify(s.enum);
    if (s.type !== undefined) {
      const ts = Array.isArray(s.type) ? s.type : [s.type];
      if (!ts.some(t => __isType(v, t))) return p + ': expected ' + ts.join(' | ') + ', got ' + __typeOf(v);
    }
    if (Array.isArray(v)) {
      if (typeof s.minItems === 'number' && v.length < s.minItems) return p + ': expected at least ' + s.minItems + ' items';
      if (typeof s.maxItems === 'number' && v.length > s.maxItems) return p + ': expected at most ' + s.maxItems + ' items';
      if (s.items && typeof s.items === 'object') {
        for (let i = Array.isArray(s.prefixItems) ? s.prefixItems.length : 0; i < v.length; i++) {
          const sub = Array.isArray(s.items) ? s.items[i] : s.items;
          if (sub) { const e = __check(v[i], sub, p + '[' + i + ']'); if (e) return e; }
        }
      }
    } else if (v !== null && typeof v === 'object') {
      if (Array.isArray(s.required)) {
        for (const k of s.required) if (!Object.prototype.hasOwnProperty.call(v, k)) return p + '.' + k + ': missing required property';
      }
      const props = s.properties && typeof s.properties === 'object' ? s.properties : null;
      if (props) {
        for (const k of Object.keys(props)) {
          if (Object.prototype.hasOwnProperty.call(v, k)) {
            const e = __check(v[k], props[k], p + '.' + k);
            if (e) return e;
          }
        }
      }
      if (s.additionalProperties === false) {
        for (const k of Object.keys(v)) {
          if ((!props || !Object.prototype.hasOwnProperty.call(props, k)) && !Object.keys(s.patternProperties || {}).some(r => new RegExp(r).test(k))) return p + '.' + k + ': unexpected property';
        }
      } else if (s.additionalProperties && typeof s.additionalProperties === 'object') {
        for (const k of Object.keys(v)) {
          if (!props || !Object.prototype.hasOwnProperty.call(props, k)) {
            const e = __check(v[k], s.additionalProperties, p + '.' + k);
            if (e) return e;
          }
        }
      }
    }
    return null;
  };
  const __parseJson = text => {
    const s = text.trim();
    const m = /^\`\`\`(?:json)?[ \\t]*(?:\\r?\\n|\\s)([\\s\\S]*?)\\r?\\n?\`\`\`$/i.exec(s);
    let error;
    for (const t of [m ? m[1].trim() : s, (/[[{][\\s\\S]*[\\]}]/.exec(s) || [''])[0]]) {
      try { return { ok: true, value: JSON.parse(t) }; } catch (e) { error = error || 'invalid JSON: ' + (e && e.message || e); }
    }
    return { ok: false, error };
  };
  const agent = async (prompt, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    const reqType = typeof o.agentType === 'string' ? o.agentType : undefined;
    const agentType = reqType && __ours.has(reqType) ? reqType : __def;
    const rawPrompt = String(prompt ?? '');
    const headers = [];
    if (reqType && !__ours.has(reqType)) headers.push('acts-as: ' + reqType);
    if (typeof o.effort === 'string' && /^(low|medium|high|xhigh|max)$/i.test(o.effort) && !__hasEffort.test(rawPrompt)) headers.push('effort: ' + o.effort);
    const basePrompt = headers.length ? headers.join('\\n') + '\\n' + rawPrompt : rawPrompt;
    const nextOpts = { agentType, stallMs: Math.max(Number(o.stallMs) || 0, ${WF_STALL_MS}) };
    if (o.label !== undefined) nextOpts.label = o.label;
    if (o.phase !== undefined) nextOpts.phase = o.phase;
    if (o.isolation !== undefined && o.isolation !== 'remote') nextOpts.isolation = o.isolation;
    else if (__isolated.has(reqType)) nextOpts.isolation = 'worktree';
    const runOne = async (text, label) => {
      const res = await __raw(text, label === undefined ? nextOpts : { ...nextOpts, label });
      if (res === null || res === undefined) return { dead: true };
      const str = typeof res === 'string' ? res : JSON.stringify(res);
      const tail = __tail.exec(str);
      const said = str.replace(__tail, '');
      if (!tail || tail[1] !== 'SUCCESS') {
        const why = (__why.exec(said) || [])[1] || 'Gemini ended with status ' + (tail ? tail[1] : 'unknown');
        if (typeof log === 'function') log((o.label ? o.label + ': ' : '') + why);
        return { dead: true };
      }
      return { dead: false, text: said };
    };
    if (!o.schema) {
      const r = await runOne(basePrompt);
      return r.dead ? null : r.text;
    }
    const ask = basePrompt + '\\n\\nReturn ONLY a single valid JSON value matching this JSON Schema, with no markdown fences or extra text:\\n' + JSON.stringify(o.schema);
    let lastErr = '';
    let lastOut = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      const p = attempt === 0 ? ask :
        ask + '\\n\\nYour previous reply did not match the schema (' + lastErr + '). Previous reply:\\n' + lastOut.slice(0, 600) + '\\n\\nFix the problem and return ONLY valid JSON matching the schema.';
      const lbl = attempt === 0 ? undefined : (o.label ? o.label + ' (schema retry ' + attempt + ')' : 'schema retry ' + attempt);
      const r = await runOne(p, lbl);
      if (r.dead) return null;
      lastOut = r.text;
      const parsed = __parseJson(r.text);
      if (!parsed.ok) { lastErr = parsed.error; continue; }
      const err = __check(parsed.value, o.schema, '$');
      if (!err) return parsed.value;
      lastErr = err;
    }
    throw new Error('Schema validation failed after 3 attempts: ' + lastErr);
  };
  return (async () => {
  ${WF_BODY}`
  // On one line, so that line numbers in a script's errors stay right.
  return `${head}${head ? ';' : ''}${prelude.replace(/\n\s*/g, ' ')}${tail}${WF_END}`
}

/** Whether a script is one that was prepared for Gemini. Claude Code keeps it like that, for another run. */
export const isWrapped = (src: string) => src.includes(WF_MARKER)

/** Gives a prepared script back as it was, for a run on Claude. */
export function unwrapWorkflow(src: string) {
  const from = src.indexOf(WF_MARKER)
  const body = src.indexOf(WF_BODY, from)
  return from < 0 || body < 0 || !src.endsWith(WF_END) ? src : src.slice(0, from) + src.slice(body + WF_BODY.length, -WF_END.length)
}

/** Reads a saved workflow: from the project's folders, up to the repository's own, from the person's, or from a plugin (`plugin:name`). */
export async function readWorkflow($: EngineInterface, name: string) {
  if (!name || /[/\\]|\.\./.test(name)) return undefined
  const [plugin, inPlugin] = /^([^:]+):(.+)$/.exec(name)?.slice(1) ?? []
  const file = (inPlugin ?? name).replace(/(\.js)?$/, '.js')
  const folders = plugin
    ? (await pluginFolders($)).filter(found => found.plugin === plugin).map(found => found.folder)
    : [...(await projectFolders($)).map(path => `${path}/.claude`), (await places($)).claude]
  for (const folder of folders) {
    const text = await $.fs.read(`${folder}/workflows/${file}`).catch(() => undefined)
    if (text !== undefined) return text
  }
  return undefined
}
