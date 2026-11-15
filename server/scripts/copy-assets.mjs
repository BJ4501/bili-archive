import { cp } from 'node:fs/promises';

// tsc 不复制协议文件，运行时按相对路径加载的 protobuf 定义须随构建产物发布。
await cp(
  new URL('../src/integrations/bilibili/protocol/', import.meta.url),
  new URL('../dist/integrations/bilibili/protocol/', import.meta.url),
  { recursive: true },
);
