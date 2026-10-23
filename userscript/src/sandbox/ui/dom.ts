// DOM helpers for the script's own UI. Text only ever goes through textContent (F-US-14).

type Attrs = Record<string, string | boolean | undefined>

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue
    el.setAttribute(name, value === true ? '' : value)
  }
  for (const child of children) el.append(typeof child === 'string' ? document.createTextNode(child) : child)
  return el
}

export function setText(el: Element, text: string): void {
  el.textContent = text
}

const HOST_TAG = 'bili-archive-ui'
const STYLE = `
:host { all: initial; }
.badge { position: fixed; left: 12px; bottom: 12px; z-index: 2147483646; display: flex; gap: 6px; align-items: center;
  padding: 4px 10px; border-radius: 14px; font: 12px/1.6 system-ui, sans-serif; color: #fff; background: #61666d;
  cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,.3); user-select: none; }
.badge[data-source="nas"] { background: #00a1d6; }
.badge[data-source="error"] { background: #d9534f; }
.badge[data-source="unconfigured"] { background: #9499a0; }
.badge .warn { background: #f0ad4e; color: #222; border-radius: 8px; padding: 0 6px; }
.dead { position: fixed; left: 0; right: 0; top: 0; z-index: 2147483647; display: flex; gap: 12px; align-items: center;
  justify-content: center; padding: 10px 16px; font: 14px/1.6 system-ui, sans-serif; color: #18191c; background: #fff3cd;
  border-bottom: 1px solid #e0c36b; box-shadow: 0 1px 4px rgba(0,0,0,.2); }
.dead[hidden] { display: none; }
.dead a { color: #fff; background: #00a1d6; border-radius: 4px; padding: 2px 12px; text-decoration: none; }
.dead a[hidden] { display: none; }
.dead button { border: 0; background: none; font-size: 18px; line-height: 1; padding: 0 4px; }
.card { position: fixed; z-index: 2147483647; background: #fff; color: #18191c; font: 14px/1.6 system-ui, sans-serif;
  border-radius: 8px; box-shadow: 0 4px 24px rgba(0,0,0,.3); padding: 16px 20px; }
.panel { left: 50%; top: 10vh; transform: translateX(-50%); width: 440px; max-height: 80vh; overflow: auto; }
.notice { right: 16px; top: 16px; width: 360px; }
.toast { left: 12px; bottom: 48px; max-width: 360px; padding: 8px 14px; cursor: pointer; }
.toast[data-kind="error"] { color: #d9534f; }
h2 { font-size: 16px; margin: 0 0 12px; }
label { display: block; margin: 10px 0 2px; }
label.inline { display: flex; gap: 6px; align-items: center; }
input[type=url], input[type=password], select, textarea { box-sizing: border-box; width: 100%; padding: 4px 6px; font: inherit; }
textarea { height: 50vh; font: 12px/1.4 monospace; }
.hint { color: #61666d; font-size: 12px; margin: 2px 0; }
.msg { min-height: 1.6em; margin: 8px 0 0; }
.msg[data-kind="error"] { color: #d9534f; }
.actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 12px; }
button { font: inherit; padding: 3px 12px; cursor: pointer; }
`

export function mountRoot(): Promise<ShadowRoot> {
  return new Promise((resolve) => {
    const mount = () => {
      const host = document.createElement(HOST_TAG)
      const root = host.attachShadow({ mode: 'open' })
      root.append(h('style', {}, STYLE))
      document.documentElement.append(host)
      resolve(root)
    }
    if (document.body) mount()
    else document.addEventListener('DOMContentLoaded', mount, { once: true })
  })
}
