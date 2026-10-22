// Stand-in for bilibili's <bili-comments> web component (open shadow root here so tests can
// reach it). reply/wbi/main with cursor paging, reply/reply per root, writes via POST.
// UGC is rendered with textContent only.
(function () {
  'use strict'
  const API = 'https://api.bilibili.com'
  const STYLE = `.r{border-bottom:1px solid #eee;padding:8px 0;font-size:14px}.u{color:#fb7299;font-size:13px}
    .sub{margin-left:32px;font-size:13px}.av{width:24px;height:24px;border-radius:50%;vertical-align:middle;margin-right:6px}
    button{margin-right:6px}`

  const el = (tag, cls, text) => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined) e.textContent = text
    return e
  }
  const form = (params) => new URLSearchParams(params)
  const post = (path, params) =>
    fetch(API + path, { method: 'POST', credentials: 'include', body: form(params) }).then((r) => r.json())

  class BiliComments extends HTMLElement {
    constructor() {
      super()
      this.root = this.attachShadow({ mode: 'open' })
      this.stats = { mainPages: 0, replies: 0, subPages: 0, writes: [] }
    }

    load(aid) {
      this.aid = aid
      this.mode = 3
      this.offset = ''
      this.stats.mainPages = 0
      this.stats.replies = 0
      if (window.__sim) window.__sim.comments = this.stats
      this.root.textContent = ''
      this.root.append(el('style', '', STYLE))
      this.header = el('h3', 'count', '评论')
      this.list = el('div', 'list')
      this.more = el('button', 'more', '加载更多')
      this.more.hidden = true
      this.more.addEventListener('click', () => this.page())
      const input = el('textarea', 'reply-input')
      input.placeholder = '发一条友善的评论'
      const send = el('button', 'reply-send', '发布')
      send.addEventListener('click', () => {
        post('/x/v2/reply/add', { oid: aid, type: 1, message: input.value, plat: 1, csrf: 'sim' }).then((j) => {
          this.stats.writes.push('add:' + j.code)
          input.value = ''
        })
      })
      this.root.append(this.header, input, send, this.list, this.more)
      return this.page()
    }

    page() {
      const params = new URLSearchParams({
        oid: this.aid,
        type: 1,
        mode: this.mode,
        pagination_str: JSON.stringify({ offset: this.offset }),
        plat: 1,
        web_location: 1315875,
      })
      const aid = this.aid
      return fetch(API + '/x/v2/reply/wbi/main?' + params, { credentials: 'include' })
        .then((r) => r.json())
        .then((j) => {
          if (aid !== this.aid) return
          if (j.code !== 0) throw new Error('reply code ' + j.code)
          const d = j.data
          this.stats.mainPages += 1
          this.header.textContent = '评论 ' + d.cursor.all_count
          const tops = this.stats.mainPages === 1 ? d.top_replies || [] : []
          for (const r of [...tops, ...(d.replies || [])]) this.list.append(this.item(r))
          this.offset = (d.cursor.pagination_reply && d.cursor.pagination_reply.next_offset) || ''
          this.more.hidden = !!d.cursor.is_end || !this.offset
        })
        .catch((err) => window.__sim && window.__sim.errors.push('comments: ' + err.message))
    }

    item(r, sub) {
      this.stats.replies += sub ? 0 : 1
      const box = el('div', sub ? 'r sub' : 'r')
      box.dataset.rpid = String(r.rpid)
      const head = el('div', 'u')
      const avatar = el('img', 'av')
      avatar.alt = ''
      if (r.member && r.member.avatar) avatar.src = r.member.avatar
      head.append(avatar, el('span', 'name', r.member ? r.member.uname : ''), el('span', 'meta', ' · 赞 ' + (r.like || 0)))
      const like = el('button', 'like', '点赞')
      like.addEventListener('click', () => {
        post('/x/v2/reply/action', { oid: this.aid, type: 1, rpid: r.rpid, action: 1, csrf: 'sim' }).then((j) =>
          this.stats.writes.push('action:' + j.code),
        )
      })
      box.append(head, el('div', 'msg', r.content ? r.content.message : ''), like)
      if (!sub && r.rcount > 0) {
        const subs = el('div', 'subs')
        const open = el('button', 'open-sub', '查看 ' + r.rcount + ' 条回复')
        open.addEventListener('click', () => this.subPage(r.rpid, 1, subs, open))
        box.append(open, subs)
      }
      return box
    }

    subPage(root, pn, container, button) {
      const params = new URLSearchParams({ oid: this.aid, type: 1, root, ps: 10, pn, web_location: 333.788 })
      return fetch(API + '/x/v2/reply/reply?' + params, { credentials: 'include' })
        .then((r) => r.json())
        .then((j) => {
          if (j.code !== 0) throw new Error('reply/reply code ' + j.code)
          this.stats.subPages += 1
          container.textContent = ''
          for (const r of j.data.replies || []) container.append(this.item(r, true))
          button.hidden = true
        })
        .catch((err) => window.__sim && window.__sim.errors.push('sub-replies: ' + err.message))
    }
  }

  customElements.define('bili-comments', BiliComments)
})()
