import { Fragment, type ReactNode } from 'react';
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block';
import { trimUrl } from './util.ts';

/**
 * A deliberately small formatter for assistant text: links, bare URLs, bold,
 * inline code, headings and fenced code. Everything is built as React nodes,
 * so model output can never inject markup.
 */

const INLINE =
  /\[(?<label>[^\]\n]+)\]\((?<href>https?:\/\/[^\s)]+)\)|(?<url>https?:\/\/[^\s<>"'`]+)|\*\*(?=\S)(?<bold>[^\n]+?)(?<=\S)\*\*|`(?<code>[^`\n]+)`/g;

export function ExternalLink({
  href,
  title,
  children,
}: {
  href: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      title={title}
      target="_blank"
      rel="noreferrer"
      className="rounded-xs font-medium text-foreground underline underline-offset-4 outline-none hover:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {children}
    </a>
  );
}

function inline(text: string, links = true): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(INLINE)) {
    const { label, href, url, bold, code } = match.groups ?? {};
    const key = match.index;
    let node: ReactNode = match[0];
    let length = match[0].length;

    if (label !== undefined && href !== undefined) {
      if (links && URL.canParse(href)) {
        node = (
          <ExternalLink key={key} href={href}>
            {inline(label, false)}
          </ExternalLink>
        );
      }
    } else if (url !== undefined) {
      const clean = trimUrl(url);
      length = clean.length;
      node =
        links && URL.canParse(clean) ? (
          <ExternalLink key={key} href={clean}>
            {clean}
          </ExternalLink>
        ) : (
          clean
        );
    } else if (bold !== undefined) {
      node = <strong key={key}>{inline(bold, links)}</strong>;
    } else if (code !== undefined) {
      node = (
        <code key={key} className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.85em]">
          {code}
        </code>
      );
    }

    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    nodes.push(node);
    cursor = match.index + length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

type Block = { kind: 'text' | 'code'; text: string };

function splitBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  let lines: string[] = [];
  let inCode = false;
  const flush = (): void => {
    const joined = lines.join('\n');
    lines = [];
    const text = inCode ? joined : joined.replace(/^\n+|\n+$/g, '');
    if (text) blocks.push({ kind: inCode ? 'code' : 'text', text });
  };
  for (const line of source.split('\n')) {
    if (/^\s*```/.test(line)) {
      flush();
      inCode = !inCode;
    } else {
      lines.push(line);
    }
  }
  flush();
  return blocks;
}

const HEADING = /^#{1,6}\s+(.+)$/;
const BULLET = /^\s{0,3}[-*]\s+(.+)$/;

/** Consecutive bullet lines become one list; every other line stands alone. */
type Chunk = { list: string[] } | { line: string };

function chunks(text: string): Chunk[] {
  const out: Chunk[] = [];
  for (const line of text.split('\n')) {
    const bullet = BULLET.exec(line)?.[1];
    const last = out.at(-1);
    if (bullet === undefined) out.push({ line });
    else if (last && 'list' in last) last.list.push(bullet);
    else out.push({ list: [bullet] });
  }
  return out;
}

function TextBlock({ text }: { text: string }) {
  const parts = chunks(text);
  return (
    <div className="whitespace-pre-wrap">
      {parts.map((part, index) => {
        const previous = parts[index - 1];
        // A list is a block and breaks the line by itself, so only a line needs one after it.
        const lineBreak = previous !== undefined && 'line' in previous && '\n';
        if ('list' in part) {
          return (
            <Fragment key={index}>
              {lineBreak}
              <ul className="list-disc pl-5">
                {part.list.map((item, itemIndex) => (
                  <li key={itemIndex}>{inline(item)}</li>
                ))}
              </ul>
            </Fragment>
          );
        }
        const heading = HEADING.exec(part.line)?.[1];
        return (
          <Fragment key={index}>
            {lineBreak}
            {heading === undefined ? inline(part.line) : <strong>{inline(heading)}</strong>}
          </Fragment>
        );
      })}
    </div>
  );
}

export function RichText({ text }: { text: string }) {
  return splitBlocks(text).map((block, index) =>
    block.kind === 'code' ? (
      <CodeBlock key={index} size="sm" className="my-2">
        <CodeBlockContent>{block.text}</CodeBlockContent>
      </CodeBlock>
    ) : (
      <TextBlock key={index} text={block.text} />
    ),
  );
}
