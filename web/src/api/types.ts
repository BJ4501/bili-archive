export interface Owner {
  mid: number | null
  name: string | null
}

export interface VideoCard {
  aid: string
  bvid: string
  title: string | null
  cover: string | null
  owner: Owner
  duration: number | null
  pages: number
  pubdate: string | null
  fav_time: string | null
  view: number | null
  remote_status: string
  archive_status: string
}

export interface VideoList {
  total: number
  page: number
  page_size: number
  items: VideoCard[]
}

export interface PageInfo {
  cid: string
  page_no: number
  part_title: string
  duration: number | null
  removed_at: string | null
}

export interface VideoDetail {
  aid: string
  bvid: string
  title: string | null
  desc: string | null
  owner: Owner
  duration: number | null
  remote_status: string
  archive_status: string
  url: string
  pages: PageInfo[]
}

export interface Stats {
  storage: { media_bytes: number }
  library: Record<string, unknown>
}
