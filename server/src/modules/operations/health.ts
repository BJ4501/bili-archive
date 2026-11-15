export class HealthService {
  constructor(
    private readonly database: { available(): boolean },
    private readonly version: string,
  ) {}
  status(): { status: string; db: string; version: string } {
    try {
      if (this.database.available()) return { status: 'ok', db: 'ok', version: this.version };
    } catch {
      /* 数据库关闭或损坏时仍返回可读的健康状态。 */
    }
    return { status: 'degraded', db: 'error', version: this.version };
  }
}
