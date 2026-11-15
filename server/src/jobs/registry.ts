import type { Clock } from '../shared/time.js';
import type { JobRequest, JobView } from './types.js';

export const DEFAULT_LEASE = 300;

/** 处理器只接收执行上下文；业务服务在注册时注入，不通过全局容器取依赖。 */
export interface JobContext {
  job: JobView;
  clock: Clock;
  signal: AbortSignal;
  heartbeat(): boolean;
}

/** 处理器返回后续任务，由队列与当前任务的成功状态一起提交；lease 以秒计。 */
export interface JobSpec {
  type: string;
  priority: number;
  handler(context: JobContext): Promise<readonly JobRequest[] | void>;
  uses_api?: boolean;
  lease?: number;
}

export class UnknownJobTypeError extends Error {}

/** 显式注册处理器及 API/租约属性，未知类型报错而不回退到通用处理器。 */
export class JobRegistry {
  private readonly specs = new Map<string, Required<JobSpec>>();

  constructor(specs: readonly JobSpec[] = []) {
    for (const spec of specs) this.register(spec);
  }

  /** 同名注册覆盖旧定义；默认视为 API 任务，租约为五分钟。 */
  register(spec: JobSpec): void {
    this.specs.set(spec.type, { uses_api: true, lease: DEFAULT_LEASE, ...spec });
  }

  get(type: string): Required<JobSpec> {
    const spec = this.specs.get(type);
    if (!spec) throw new UnknownJobTypeError(`unknown job type ${type}`);
    return spec;
  }

  apiTypes(): string[] {
    return [...this.specs.values()].filter((spec) => spec.uses_api).map((spec) => spec.type);
  }

  maxLease(): number {
    return this.specs.size ? Math.max(...[...this.specs.values()].map((spec) => spec.lease)) : DEFAULT_LEASE;
  }
}
