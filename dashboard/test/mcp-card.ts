import { runInNewContext } from 'node:vm';

type ClickEvent = { defaultPrevented: boolean; preventDefault(): void };
const navigations: string[] = [];

class Element {
  private nodes: (Element | string)[] = [];
  private clickListener?: (event: ClickEvent) => void;
  readonly attributes = new Map<string, string>();
  className = '';
  hidden = false;
  href = '';
  target = '';
  rel = '';
  readonly localName: string;

  constructor(localName: string) {
    this.localName = localName;
  }

  get children() {
    return this.nodes.filter(node => node instanceof Element);
  }

  get textContent(): string {
    return this.nodes.map(node => typeof node === 'string' ? node : node.textContent).join('');
  }

  set textContent(value: string) {
    this.nodes = value ? [value] : [];
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    if (name === 'href') this.href = '';
  }

  replaceChildren() {
    this.nodes = [];
  }

  append(child: Element | string) {
    if (child !== '') this.nodes.push(child);
  }

  addEventListener(type: string, listener: (event: ClickEvent) => void) {
    if (type === 'click') this.clickListener = listener;
  }

  click() {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    this.clickListener?.(event);
    if (!event.defaultPrevented && this.localName === 'a' && this.href) navigations.push(this.href);
    return !event.defaultPrevented;
  }

  tree(): unknown {
    return [this.localName, ...this.nodes.map(node => typeof node === 'string' ? node : node.tree())];
  }
}

type Message = {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

export function runCard(script: string, options: { popups?: boolean } = {}) {
  const elements = new Map<string, Element>();
  const sent: Message[] = [];
  const opened: { url: string; target: string; popup: { opener: unknown } }[] = [];
  const window = {
    open(url: string, target: string) {
      if (options.popups === false) return null;
      const popup = { opener: window as unknown };
      opened.push({ url, target, popup });
      return popup;
    },
  };
  navigations.length = 0;
  const parent = { postMessage(message: Message) { sent.push(message); } };
  let receive: ((event: { source: object; data: unknown }) => void) | undefined;
  let visibilityChanged: (() => void) | undefined;
  function element(id: string) {
    const existing = elements.get(id);
    if (existing) return existing;
    const created = new Element(id === 'summary' ? 'div' : id === 'summary-toggle' ? 'button' : id === 'title' ? 'h2' : id === 'link' ? 'a' : id);
    elements.set(id, created);
    return created;
  }
  const document = {
    documentElement: { style: { colorScheme: '' } },
    hidden: false,
    getElementById: element,
    createElement: (tag: string) => new Element(tag),
    addEventListener(type: string, listener: () => void) {
      if (type === 'visibilitychange') visibilityChanged = listener;
    },
  };
  runInNewContext(script, {
    document, parent, window, URL, Date, setTimeout, clearTimeout,
    addEventListener(type: string, listener: typeof receive) {
      if (type === 'message') receive = listener;
    },
  });
  function deliver(message: Message, source: object = parent) {
    receive?.({ source, data: { jsonrpc: '2.0', ...message } });
  }
  return {
    element, sent, deliver, opened, navigations,
    rootStyle: document.documentElement.style,
    calls: () => sent.filter(message => message.method === 'tools/call'),
    linkRequests: () => sent.filter(message => message.method === 'ui/open-link'),
    initialize(hostCapabilities: object = { serverTools: {} }) {
      deliver({ id: 1, result: { hostCapabilities } });
    },
    notify(result: unknown) {
      deliver({ method: 'ui/notifications/tool-result', params: result });
    },
    setHidden(hidden: boolean) {
      document.hidden = hidden;
      visibilityChanged?.();
    },
  };
}
