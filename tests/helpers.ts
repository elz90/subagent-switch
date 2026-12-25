/**
 * A path as this mod wrote it. Claude Code hands it on as the system it runs on spells
 * it: Windows puts a drive in front of `/home/me`, Linux a folder in front of `C:/Users`.
 */
export function plain(path: string) {
  const slashed = path.replaceAll('\\', '/')
  return /[A-Z]:\/(?:Users|Tools)\b.*$/.exec(slashed)?.[0] ?? slashed.replace(/^[A-Z]:(?=\/)/, '')
}

/** The settings that keep agy's file tools from writing. */
export const LOCK = '{"permissions":{"deny":["write_file(*)"]}}'
