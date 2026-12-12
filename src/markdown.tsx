// How answers are rendered. The text comes from an AI, so it is not trusted:
// - a link opens in the user's own browser (http, https and mailto only), never inside this window;
// - an image is never loaded, because its URL could carry text out of the chat to any server.
//   Its description is shown instead.

import type { AnchorHTMLAttributes, ImgHTMLAttributes } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { safeHref } from "../shared/links";
import { openLink } from "./core";

function Link({ href, children }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const target = safeHref(href);
  if (!target) return <span>{children}</span>;
  return (
    <a
      href={target}
      title={target}
      onClick={(e) => {
        e.preventDefault();
        openLink(target);
      }}
    >
      {children}
    </a>
  );
}

const Image = ({ alt }: ImgHTMLAttributes<HTMLImageElement>) => (alt ? <span className="md-img">[{alt}]</span> : null);

const components: Components = { a: Link, img: Image };

export function Answer({ text }: { text: string }) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} components={components}>
      {text}
    </Markdown>
  );
}
