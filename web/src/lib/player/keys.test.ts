import { describe, expect, it } from 'vitest'
import { clampVolume, keyAction } from './keys'

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mods,
})
const el = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable })

describe('keyAction', () => {
  it('maps player hotkeys', () => {
    expect([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'f', 'D'].map((k) => keyAction(key(k), el('BODY')))).toEqual([
      'toggle-play',
      'seek-back',
      'seek-forward',
      'volume-up',
      'volume-down',
      'fullscreen',
      'toggle-danmaku',
    ])
    expect(keyAction(key('x'), null)).toBeNull()
  })

  it('ignores typing targets, modifiers and space on clickable elements', () => {
    expect(keyAction(key('f'), el('INPUT'))).toBeNull()
    expect(keyAction(key('d'), el('DIV', true))).toBeNull()
    expect(keyAction(key('ArrowLeft'), el('SELECT'))).toBeNull()
    expect(keyAction(key('f', { ctrlKey: true }), el('BODY'))).toBeNull()
    expect(keyAction(key(' '), el('BUTTON'))).toBeNull()
    expect(keyAction(key('f'), el('BUTTON'))).toBe('fullscreen')
  })

  it('clamps volume steps', () => {
    expect(clampVolume(1.05)).toBe(1)
    expect(clampVolume(-0.1)).toBe(0)
    expect(clampVolume(0.30000000000000004)).toBe(0.3)
  })
})
