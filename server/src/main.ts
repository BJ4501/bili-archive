#!/usr/bin/env node
import { runCli } from './app/cli.js';

// 让事件循环自然结束，避免强制退出截断尚未完成的输出。
process.exitCode = await runCli(process.argv.slice(2));
