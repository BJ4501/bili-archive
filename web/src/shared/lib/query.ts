export type QueryValue = string | null;
export type Query = Record<string, QueryValue | QueryValue[] | undefined>;

export const readQuery = (params: URLSearchParams): Query =>
  Object.fromEntries(Array.from(new Set(params.keys()), (key) => [key, params.getAll(key)]));
