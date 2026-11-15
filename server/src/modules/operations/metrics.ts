import { number, object, text, type JsonObject, type JsonValue } from '../../shared/json.js';

type Sample = { value: JsonValue; labels: Record<string, string> };
class Family {
  readonly samples: Sample[] = [];

  constructor(
    readonly name: string,
    readonly kind: 'counter' | 'gauge',
    readonly help: string,
  ) {}

  add(value: JsonValue, labels: Record<string, string> = {}): this {
    this.samples.push({ value, labels });
    return this;
  }
}

// Prometheus 标签值单独转义，不将换行、引号或反斜杠直接插入文本协议。
const escape = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('"', '\\"');

/** Prometheus 指标只渲染已采样数据，不触发 B 站请求，也不把历史缺项补成零。 */
export function renderMetrics(
  version: string,
  jobs: JsonObject,
  queue: JsonObject,
  endpoints: JsonObject,
  circuit: JsonObject,
  library: JsonObject,
  disk: JsonObject,
): string {
  const finished = new Family('jobs_total', 'counter', 'Finished job runs by type and outcome');
  for (const [type, value] of Object.entries(object(jobs.by_type)).sort(([a], [b]) => a.localeCompare(b)))
    for (const [outcome, count] of Object.entries(object(value)).sort(([a], [b]) => a.localeCompare(b)))
      finished.add(count, { type, outcome });

  const queued = new Family('queue_jobs', 'gauge', 'Jobs by priority and status');
  for (const [priority, statuses] of Object.entries(queue))
    for (const [status, count] of Object.entries(object(statuses))) queued.add(count, { priority, status });

  const requests = new Family('api_requests_total', 'counter', 'Bilibili API requests by outcome'),
    ratio = new Family('api_success_ratio', 'gauge', 'Bilibili API success ratio per endpoint');
  for (const [endpoint, value] of Object.entries(endpoints)) {
    const counter = object(value);
    for (const outcome of ['ok', 'api_error', 'http_error', 'risk'])
      requests.add(counter[outcome]!, { endpoint, outcome });
    if (counter.success_rate !== null) ratio.add(counter.success_rate!, { endpoint });
  }

  const videos = new Family('videos', 'gauge', 'Videos by archive status');
  for (const [archive_status, count] of Object.entries(object(library.archive_status)))
    videos.add(count, { archive_status });

  const families = [
    new Family('info', 'gauge', 'Build information').add(1, { version }),
    finished,
    new Family('job_failure_streak', 'gauge', 'Consecutive failed job runs').add(jobs.failure_streak!),
    queued,
    requests,
    ratio,
    new Family('circuit_open', 'gauge', '1 while the circuit breaker pauses API calls').add(
      Number(circuit.state !== 'closed'),
    ),
    new Family('circuit_trips_total', 'counter', 'Circuit breaker trips').add(circuit.trips!),
    new Family('media_bytes', 'gauge', 'Bytes of stored media tracks').add(library.media_bytes!),
    videos,
  ];
  if (disk.total !== null)
    families.push(
      new Family('disk_total_bytes', 'gauge', 'Data volume size').add(disk.total!),
      new Family('disk_free_bytes', 'gauge', 'Data volume free space').add(disk.free!),
    );

  return (
    families
      .flatMap((family) => {
        const name = `bili_archive_${family.name}`;
        return [
          `# HELP ${name} ${family.help}`,
          `# TYPE ${name} ${family.kind}`,
          ...family.samples.map(({ value, labels }) => {
            const label = Object.entries(labels)
              .map(([key, value]) => `${key}="${escape(value)}"`)
              .join(',');
            return `${name}${label ? `{${label}}` : ''} ${typeof value === 'bigint' ? String(value) : text(number(value))}`;
          }),
        ];
      })
      .join('\n') + '\n'
  );
}
