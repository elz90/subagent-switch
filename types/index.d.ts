/** Who works as a subagent. */
export type Mode = 'gemini' | 'claude'

declare module 'claude-code' {
  interface PluginState {
    'subagent-switch': {
      /** The mode as the button shows it. `$.store` holds the real one, for every chat. */
      shown: Mode
      /** When Gemini's limit resets, in milliseconds since 1970; 0 while it isn't used up. */
      limit: number
    }
  }
  interface PluginComponents {
    'subagent-switch': {
      /** The note that tells Claude who the subagents are. */
      mode: { text: string; data?: { mode: Mode } }
    }
  }
}
