import { Fragment } from 'react';
import type { Highlight } from '@/api/types';
import { highlightSegments } from '../model/search';

export default function HighlightText({ content, highlights }: { content: string; highlights: Highlight[] }) {
  return (
    <span className="highlight-text">
      {highlightSegments(content, highlights).map((segment, index) =>
        segment.hit ? <mark key={index}>{segment.text}</mark> : <Fragment key={index}>{segment.text}</Fragment>,
      )}
    </span>
  );
}
