import { cp } from 'node:fs/promises';

await cp(
  new URL('../src/integrations/bilibili/protocol/', import.meta.url),
  new URL('../dist/integrations/bilibili/protocol/', import.meta.url),
  { recursive: true },
);
