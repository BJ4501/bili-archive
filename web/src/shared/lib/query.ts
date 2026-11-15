export type QueryValue = string | null;
export type Query = Record<string, QueryValue | QueryValue[] | undefined>;

/** 保留同名参数的全部值和出现顺序，由各业务模型决定如何取值。 */
export const readQuery = (params: URLSearchParams): Query =>
  Object.fromEntries(Array.from(new Set(params.keys()), (key) => [key, params.getAll(key)]));
