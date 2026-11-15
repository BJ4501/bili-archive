/** 外部 B 站调用错误的分类基类，调用方可与本地程序错误区分。 */
export class BiliError extends Error {}

/** HTTP 可达但业务 code 非成功，保留接口名与原始业务码供状态映射。 */
export class BiliApiError extends BiliError {
  constructor(
    readonly endpoint: string,
    readonly code: number,
    readonly apiMessage = '',
  ) {
    super(`${endpoint}: code ${code} ${apiMessage}`.trim());
  }
}

export class NotLoggedInError extends BiliApiError {}

/** 风控须进入熔断等待，不按普通业务错误回退或连续重试。 */
export class RiskControlError extends BiliError {
  constructor(
    readonly endpoint: string,
    readonly reason: string,
  ) {
    super(`${endpoint}: risk control (${reason})`);
  }
}

/** 请求尚未发出即被熔断拒绝，retryAt 为可重试的 Unix 秒时间点。 */
export class CircuitOpenError extends BiliError {
  constructor(
    readonly retryAt: number,
    readonly reason: string,
  ) {
    super(`bilibili requests paused (${reason})`);
  }
}

export class TransportError extends BiliError {}
