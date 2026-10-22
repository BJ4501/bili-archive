// F-US-3: /compat/lookup results cached per bvid for the lifetime of the page.

import type { NasClient } from './nas'

export interface LookupPage {
  cid: number
  page_no: number
  part_title: string
  removed: boolean
  has_media: boolean
  qualities: number[]
  subtitles: { lan: string; lan_doc: string }[]
}

export interface LookupData {
  aid: number
  bvid: string
  duration: number
  remote_status: string
  archive_status: string
  title: string
  desc: string
  pages: LookupPage[]
}

export type LookupResult =
  | { state: 'archived'; data: LookupData }
  | { state: 'missing' }
  | { state: 'error'; message: string }

export class LookupCache {
  private readonly entries = new Map<string, Promise<LookupResult>>()

  constructor(private readonly nas: NasClient) {}

  get(bvid: string): Promise<LookupResult> {
    let entry = this.entries.get(bvid)
    if (!entry) {
      entry = this.fetch(bvid)
      this.entries.set(bvid, entry)
      entry.then((result) => {
        if (result.state === 'error') this.entries.delete(bvid)
      })
    }
    return entry
  }

  peek(bvid: string): Promise<LookupResult> | undefined {
    return this.entries.get(bvid)
  }

  private async fetch(bvid: string): Promise<LookupResult> {
    try {
      const envelope = await this.nas.json<LookupData>('/compat/lookup', { bvid })
      return envelope ? { state: 'archived', data: envelope.data } : { state: 'missing' }
    } catch (error) {
      return { state: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  }
}
