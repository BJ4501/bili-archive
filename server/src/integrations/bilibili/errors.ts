export class BiliError extends Error {}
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
export class RiskControlError extends BiliError {
  constructor(
    readonly endpoint: string,
    readonly reason: string,
  ) {
    super(`${endpoint}: risk control (${reason})`);
  }
}
export class CircuitOpenError extends BiliError {
  constructor(
    readonly retryAt: number,
    readonly reason: string,
  ) {
    super(`bilibili requests paused (${reason})`);
  }
}
export class TransportError extends BiliError {}
