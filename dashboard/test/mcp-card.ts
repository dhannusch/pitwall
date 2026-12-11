import { runInNewContext } from 'node:vm';

class Element {
  private nodes: (Element | string)[] = [];
  private clickListener?: () => void;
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

  addEventListener(type: string, listener: () => void) {
    if (type === 'click') this.clickListener = listener;
  }

  click() {
    this.clickListener?.();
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

export function runCard(script: string) {
  const elements = new Map<string, Element>();
  const sent: Message[] = [];
  const parent = { postMessage(message: Message) { sent.push(message); } };
  let receive: ((event: { source: object; data: unknown }) => void) | undefined;
  let visibilityChanged: (() => void) | undefined;
  function element(id: string) {
    const existing = elements.get(id);
    if (existing) return existing;
    const created = new Element(id === 'summary' ? 'div' : id === 'summary-toggle' ? 'button' : id === 'title' ? 'h2' : id);
    elements.set(id, created);
    return created;
  }
  const document = {
    hidden: false,
    getElementById: element,
    createElement: (tag: string) => new Element(tag),
    addEventListener(type: string, listener: () => void) {
      if (type === 'visibilitychange') visibilityChanged = listener;
    },
  };
  runInNewContext(script, {
    document, parent, URL, Date, setTimeout, clearTimeout,
    addEventListener(type: string, listener: typeof receive) {
      if (type === 'message') receive = listener;
    },
  });
  function deliver(message: Message, source: object = parent) {
    receive?.({ source, data: { jsonrpc: '2.0', ...message } });
  }
  return {
    element, sent, deliver,
    calls: () => sent.filter(message => message.method === 'tools/call'),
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
