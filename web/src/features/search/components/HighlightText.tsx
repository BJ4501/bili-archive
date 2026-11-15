import { Fragment } from 'react';
import type { Highlight } from '@/api/types';
import { highlightSegments } from '../model/search';

/** 命中内容始终作为文本节点渲染，避免归档文本被解释为 HTML。 */
export default function HighlightText({ content, highlights }: { content: string; highlights: Highlight[] }) {
  return (
    <span className="highlight-text">
      {highlightSegments(content, highlights).map((segment, index) =>
        segment.hit ? <mark key={index}>{segment.text}</mark> : <Fragment key={index}>{segment.text}</Fragment>,
      )}
    </span>
  );
}
