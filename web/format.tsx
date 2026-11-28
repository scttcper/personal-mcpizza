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

function TextBlock({ text }: { text: string }) {
  return (
    <div className="whitespace-pre-wrap">
      {text.split('\n').map((line, index) => {
        const heading = HEADING.exec(line)?.[1];
        return (
          <Fragment key={index}>
            {index > 0 && '\n'}
            {heading === undefined ? (
              inline(line)
            ) : (
              <strong>{inline(heading)}</strong>
            )}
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
