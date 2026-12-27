import { type ComponentProps, memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { keepLineBreaks } from '../markdown.js';
import { isLinkOutOfReach, type PageAddress } from '../opens-here.js';

const REMARK_PLUGINS = [remarkGfm];

interface TextLinkProps extends ComponentProps<'a'> {
	page: PageAddress;
}

// Links leave crew's page: it holds live sessions that a navigation would drop. A session links the
// localhost it sees, which on a phone or a tablet is the device itself: there it is only said.
export const TextLink = ({ page, ...props }: TextLinkProps) =>
	isLinkOutOfReach(props.href, page) ? (
		<span>
			{props.children} <span className="md-far">(opens only on the computer it runs on)</span>
		</span>
	) : (
		<a {...props} target="_blank" rel="noopener noreferrer" />
	);

// Rendered outside a browser (the tests) there is no address: as on crew's own computer.
const readPage = (): PageAddress => globalThis.location ?? { hostname: 'localhost', pathname: '/' };

const COMPONENTS: Components = {
	a: ({ node: _node, ...props }) => <TextLink {...props} page={readPage()} />,
	// An image in the text would point at a path on the server the browser cannot reach; the
	// session's shown images come as their own lines, served through /media.
	img: () => null,
};

interface MarkdownProps {
	text: string;
	// Every line break kept: a message written as lines, not prose.
	keepsLines?: boolean;
}

// Memoized: the streamed draft re-renders on every delta, the finished lines above it need not.
export const Markdown = memo(({ text, keepsLines = false }: MarkdownProps) => (
	<div className="md">
		<ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS}>
			{keepsLines ? keepLineBreaks(text) : text}
		</ReactMarkdown>
	</div>
));
