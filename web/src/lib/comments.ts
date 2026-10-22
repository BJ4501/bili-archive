export interface Segment {
  text: string
  emote: boolean
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function commentSegments(content: string, emotes: Record<string, string>): Segment[] {
  const names = Object.keys(emotes).filter(Boolean)
  if (!names.length) return content ? [{ text: content, emote: false }] : []
  const pattern = new RegExp(`(${names.sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})`)
  return content
    .split(pattern)
    .filter(Boolean)
    .map((text) => ({ text, emote: Object.hasOwn(emotes, text) }))
}

export const avatarInitial = (uname: string): string => [...uname.trim()][0] ?? '?'
