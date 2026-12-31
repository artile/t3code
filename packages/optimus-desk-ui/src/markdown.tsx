// oxlint-disable effecttsgo/global-timers -- copy feedback reset timer without Effect runtime
import type { Root } from "hast";
import { defaultSchema, sanitize } from "hast-util-sanitize";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { CheckIcon, CopyIcon } from "./hugeicons.tsx";
import { type ComponentProps, memo, useMemo, useRef, useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import { cn } from "./cn.ts";
import { parseT3ThreadTarget, t3ThreadHref } from "./deeplink.ts";

interface TreeNode {
  type: string;
  children?: TreeNode[];
}

function htmlAsText() {
  const walk = (node: TreeNode) => {
    if (node.type === "html") node.type = "text";
    node.children?.forEach(walk);
  };
  return (tree: TreeNode) => walk(tree);
}

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkBreaks)
  .use(htmlAsText as never)
  .use(remarkRehype);

function Code({ children }: ComponentProps<"pre">) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <div className="group/code relative">
      <pre ref={ref}>{children}</pre>
      <button
        type="button"
        aria-label="Скопіювати"
        onClick={() => {
          void navigator.clipboard.writeText(ref.current?.textContent?.trimEnd() ?? "").then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1_400);
          });
        }}
        className="absolute top-1.5 right-1.5 flex size-7 cursor-pointer items-center justify-center rounded-[9px] border border-(--desk-line) bg-(--desk-surface) text-(--desk-ink-2) opacity-0 transition-opacity hover:text-(--desk-ink) focus-visible:opacity-100 group-hover/code:opacity-100 pointer-coarse:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:size-11"
      >
        <Icon className="size-3.5" />
      </button>
    </div>
  );
}

const markdownSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), "t3-thread", "t3code"],
  },
};

const isWeb = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url);

function createMarkdownComponents(
  onOpenThread?: (environmentId: string, threadId: string) => void,
) {
  return {
    a: ({ href, children }: ComponentProps<"a">) => {
      const target = parseT3ThreadTarget(href);
      if (target !== null) {
        if (onOpenThread) {
          return (
            <button
              type="button"
              onClick={() => onOpenThread(target.environmentId, target.threadId)}
              className="inline cursor-pointer font-medium underline decoration-foreground/35 underline-offset-2 hover:decoration-foreground"
            >
              {children}
            </button>
          );
        }
        const deepHref = t3ThreadHref(target.environmentId, target.threadId);
        if (deepHref !== null) {
          return (
            <a
              href={deepHref}
              target="_top"
              rel="noreferrer"
              className="font-medium underline decoration-foreground/35 underline-offset-2 hover:decoration-foreground"
            >
              {children}
            </a>
          );
        }
      }
      return isWeb(href) ? (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      ) : (
        <span className="font-medium">{children}</span>
      );
    },
    img: ({ src, alt }: ComponentProps<"img">) =>
      isWeb(src) ? (
        <a href={src} target="_blank" rel="noopener noreferrer">
          {alt || "Зображення"}
        </a>
      ) : (
        <span className="text-muted-foreground">[{alt || "Зображення"}]</span>
      ),
    pre: Code,
    table: (props: ComponentProps<"table">) => (
      <div className="chat-markdown-table-container overflow-x-auto">
        <table {...props} />
      </div>
    ),
  };
}

export const Markdown = memo(function Markdown(props: {
  readonly text: string;
  readonly className?: string;
  readonly streaming?: boolean;
  readonly onOpenThread?: ((environmentId: string, threadId: string) => void) | undefined;
}) {
  const components = useMemo(
    () => createMarkdownComponents(props.onOpenThread),
    [props.onOpenThread],
  );
  const tree = useMemo(
    () => sanitize(parser.runSync(parser.parse(props.text)) as Root, markdownSchema) as Root,
    [props.text],
  );
  return (
    <div
      data-streaming={props.streaming || undefined}
      className={cn("chat-markdown w-full min-w-0 [overflow-wrap:anywhere]", props.className)}
    >
      {toJsxRuntime(tree, { Fragment, jsx, jsxs, components } as Parameters<
        typeof toJsxRuntime
      >[1])}
    </div>
  );
});
