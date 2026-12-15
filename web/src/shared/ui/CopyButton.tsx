import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Dialog from './Dialog';
import Icon from './Icon';
import { Button, Textarea } from './primitives';
import { useToast } from './Toast';

export default function CopyButton({
  text,
  label,
  className = '',
  disabled = false,
}: {
  text: string;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState(0);
  const notify = useToast();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(Date.now());
      notify({ message: label.replace(/^复制/, '已复制'), duration: 2000 });
    } catch {
      setManual(true);
    }
  }
  return (
    <>
      <button
        type="button"
        className={'ui-copy ' + className}
        disabled={disabled}
        title={label}
        onClick={() => void copy()}
      >
        <Icon name={copied ? 'check' : 'copy'} />
        {label}
      </button>
      {manual &&
        createPortal(
          <Dialog open title="手动复制" onClose={() => setManual(false)}>
            <p className="mb-3 text-muted">浏览器未允许直接复制，请复制下方选中的内容。</p>
            <Textarea
              aria-label="待复制内容"
              readOnly
              rows={5}
              className="w-full"
              value={text}
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="dialog-actions">
              <Button onClick={() => setManual(false)}>关闭</Button>
            </div>
          </Dialog>,
          document.body,
        )}
    </>
  );
}
