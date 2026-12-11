import { memo, type ReactElement } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const REMARK_PLUGINS = [remarkGfm];
const MARKDOWN_COMPONENTS: Components = {
  a({ children, ...props }) {
    return (
      <a {...props} rel="noreferrer">
        {children}
      </a>
    );
  },
  img({ alt }) {
    return (
      <span className="msg-markdown-image-alt">
        {alt ? `[Image: ${alt}]` : '[Image]'}
      </span>
    );
  },
};

/**
 * The one message-text renderer. The source string is read-only input:
 * mutations and clipboard actions continue to use the untouched message part.
 */
export const RoleplayMarkdown = memo(function RoleplayMarkdown({
  source,
}: {
  source: string;
}): ReactElement {
  return (
    <div className="msg-markdown">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        components={MARKDOWN_COMPONENTS}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
});
