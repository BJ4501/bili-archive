import { createHmac, randomBytes } from 'node:crypto';
import { number, object, parseJson, stringifyJson, text, type JsonObject } from '../../shared/json.js';

const AUTH_COOKIES = new Set(['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']);
export const filterAuthCookies = (cookies: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(cookies).filter(([key, value]) => AUTH_COOKIES.has(key) && value));
export class CookieParseError extends Error {}

export function parseCookieText(input: string): Record<string, string> {
  const raw = input.trim().replace(/^cookie:/i, '');
  const cookies: Record<string, string> = {};
  if (raw.split(/\r?\n/).some((line) => line.split('\t').length === 7)) {
    for (let line of raw.split(/\r?\n/)) {
      line = line.trim();
      if (line.startsWith('#HttpOnly_')) line = line.slice(10);
      else if (!line || line.startsWith('#')) continue;
      const fields = line.split('\t');
      if (fields.length === 7 && fields[0]!.replace(/^\.+/, '').endsWith('bilibili.com'))
        cookies[fields[5]!] = fields[6]!;
    }
  } else {
    for (const part of raw.replaceAll('\n', ';').split(';')) {
      const index = part.indexOf('=');
      if (index >= 0 && part.slice(0, index).trim())
        cookies[part.slice(0, index).trim()] = part
          .slice(index + 1)
          .trim()
          .replace(/^"+|"+$/g, '');
    }
  }
  const selected = filterAuthCookies(cookies);
  const missing = ['SESSDATA', 'bili_jct'].filter((key) => !selected[key]);
  if (missing.length) throw new CookieParseError(`missing cookies: ${missing.join(', ')}`);
  return selected;
}

export function cookiesFromUrl(url: string): Record<string, string> {
  const query = url.split('?', 2)[1]?.split('#', 1)[0] ?? '';
  return filterAuthCookies(
    Object.fromEntries(
      query.split('&').flatMap((part) => {
        const split = part.indexOf('=');
        return split < 0 ? [] : [[part.slice(0, split), part.slice(split + 1)]];
      }),
    ),
  );
}

export class Credential {
  constructor(
    readonly cookies: Record<string, string>,
    readonly refreshToken: string | null = null,
  ) {}
  get csrf(): string {
    return this.cookies.bili_jct ?? '';
  }
  get mid(): bigint | null {
    const value = this.cookies.DedeUserID ?? '';
    return /^\d+$/.test(value) ? BigInt(value) : null;
  }
  cookiesJson(): string {
    return stringifyJson(this.cookies);
  }
  static fromStored(cookies: string, token: string | null): Credential {
    const decoded = object(parseJson(cookies));
    return new Credential(Object.fromEntries(Object.entries(decoded).map(([key, value]) => [key, text(value)])), token);
  }
}

export class Fingerprint {
  buvid3 = '';
  buvid4 = '';
  b_nut = '';
  uuid = '';
  bili_ticket = '';
  ticket_expires = 0;
  constructor(data: JsonObject = {}) {
    for (const key of ['buvid3', 'buvid4', 'b_nut', 'uuid', 'bili_ticket'] as const) this[key] = text(data[key]);
    this.ticket_expires = number(data.ticket_expires);
  }
  get activated(): boolean {
    return Boolean(this.buvid3 && this.buvid4);
  }
  ticketDue(now: number): boolean {
    return !this.bili_ticket || now >= this.ticket_expires - 43200;
  }
  cookies(): Record<string, string> {
    return Object.fromEntries(
      Object.entries({
        buvid3: this.buvid3,
        buvid4: this.buvid4,
        b_nut: this.b_nut,
        _uuid: this.uuid,
        bili_ticket: this.bili_ticket,
        bili_ticket_expires: this.ticket_expires ? String(this.ticket_expires) : '',
      }).filter(([, value]) => value),
    );
  }
  withTicket(ticket: string, expires: number): Fingerprint {
    return new Fingerprint({
      buvid3: this.buvid3,
      buvid4: this.buvid4,
      b_nut: this.b_nut,
      uuid: this.uuid,
      bili_ticket: ticket,
      ticket_expires: expires,
    });
  }
  toJson(): string {
    return stringifyJson({ ...this });
  }
  static fromJson(raw: string): Fingerprint {
    return new Fingerprint(object(parseJson(raw)));
  }
}
export function generateUuid(milliseconds = Date.now()): string {
  const groups = [8, 4, 4, 4, 12]
    .map((length) =>
      randomBytes(length / 2)
        .toString('hex')
        .toUpperCase(),
    )
    .join('-');
  return `${groups}${String(milliseconds % 100000).padStart(5, '0')}infoc`;
}
export function ticketSign(timestamp: number): string {
  return createHmac('sha256', 'XgwSnGZ1p').update(`ts${timestamp}`).digest('hex');
}
