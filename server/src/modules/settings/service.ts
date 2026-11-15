import {
  parseRuntime,
  RUNTIME_KEYS,
  serializeRuntime,
  type RuntimeSettings,
  type Settings,
} from '../../config/settings.js';
import { DomainError } from '../../shared/errors.js';
import type { JsonObject, JsonValue } from '../../shared/json.js';
import type { SettingsRepository } from './repository.js';

/** 环境值为基线，数据库覆盖动态生效；null 撤销覆盖且整批校验后原子提交。 */
export class SettingsService {
  onChange?: (runtime: RuntimeSettings) => void;
  constructor(
    private readonly repository: SettingsRepository,
    private readonly base: Settings,
  ) {}
  value(key: string): JsonValue {
    return this.repository.value(key);
  }
  put(key: string, value: JsonValue): void {
    this.repository.put(key, value);
  }
  runtime(): RuntimeSettings {
    return parseRuntime({ ...this.base, ...this.repository.overrides() });
  }
  describe(): JsonObject {
    return {
      effective: serializeRuntime(this.runtime()),
      overrides: this.repository.overrides(),
      env: serializeRuntime(parseRuntime({ ...this.base })),
    };
  }
  update(changes: JsonObject): JsonObject {
    const unknown = Object.keys(changes)
      .filter((key) => !RUNTIME_KEYS.includes(key as (typeof RUNTIME_KEYS)[number]))
      .sort();
    if (unknown.length) throw new DomainError('invalid', `unknown: '${unknown.join(', ')}'`);
    try {
      this.repository.update(changes, (values) => serializeRuntime(parseRuntime({ ...this.base, ...values })));
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) throw new DomainError('invalid', error.message);
      throw error;
    }
    this.onChange?.(this.runtime());
    return this.describe();
  }
}
