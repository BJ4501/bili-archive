import { useState } from 'react';
import { Link } from 'react-router';
import type { LogEntry } from '@/api/admin';
import Dialog from '@/shared/ui/Dialog';
import { Button } from '@/shared/ui/primitives';
import { entryLinks, levelOf } from '../model/logs';

const timestamp = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
export function logTime(ts: string) {
  return Number.isNaN(Date.parse(ts)) ? ts : timestamp.format(new Date(ts)).replaceAll('/', '-');
}
export function Level({ name }: { name: string }) {
  return (
    <span className="log-level" data-level={levelOf(name)}>
      {name}
    </span>
  );
}
export default function LogDetails({ entry, onClose }: { entry: LogEntry; onClose: () => void }) {
  const [feedback, setFeedback] = useState('');
  const { job, bv } = entryLinks(entry);
  async function copy(full: boolean) {
    try {
      await navigator.clipboard.writeText(full ? JSON.stringify(entry, null, 2) : entry.message);
      setFeedback(full ? '已复制完整日志' : '已复制正文');
    } catch {
      setFeedback('复制失败，请选中文字手动复制');
    }
  }
  return (
    <Dialog title="日志详情" open onClose={onClose}>
      <div className="log-detail">
        <div>
          <Level name={entry.level} />
          <time title={entry.ts}>{logTime(entry.ts)}</time>
        </div>
        <h3>来源</h3>
        <code>{entry.logger}</code>
        <h3>
          日志内容<button onClick={() => copy(false)}>复制正文</button>
        </h3>
        <pre>{entry.message}</pre>
        {entry.exc && (
          <>
            <h3>异常堆栈</h3>
            <pre>{entry.exc}</pre>
          </>
        )}
        {entry.extra && (
          <>
            <h3>附加信息</h3>
            <pre>{JSON.stringify(entry.extra, null, 2)}</pre>
          </>
        )}
        {(job || bv) && (
          <>
            <h3>关联记录</h3>
            <div>
              {job && <Link to={'/admin/jobs?q=%23' + job}>查看任务 #{job} →</Link>}
              {bv && <Link to={'/watch/' + bv}>查看视频 {bv} →</Link>}
            </div>
          </>
        )}
        <footer>
          <span role="status">{feedback}</span>
          <Button onClick={() => copy(true)} variant="primary">
            复制完整日志
          </Button>
        </footer>
      </div>
    </Dialog>
  );
}
