import { statfsSync } from 'node:fs';
import { dirname } from 'node:path';

/** 容量以字节计；free 使用当前进程可用块数，不包含文件系统保留空间。 */
export interface DiskUsage {
  total: bigint;
  free: bigint;
}

/** 数据目录尚未建立时探测最近的已存在父目录；其他文件系统错误交给调用方处理。 */
export function diskUsage(path: string): DiskUsage {
  for (;;) {
    try {
      const usage = statfsSync(path, { bigint: true });
      return { total: usage.blocks * usage.bsize, free: usage.bavail * usage.bsize };
    } catch (error) {
      const parent = dirname(path);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw error;
      path = parent;
    }
  }
}
