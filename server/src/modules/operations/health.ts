/** 健康探针只检查本地数据库可用性，不因 B 站不可达而判定进程不可用。 */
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
