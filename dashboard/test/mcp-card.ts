import { runInNewContext } from 'node:vm';

class Element {
  textContent = '';
  hidden = false;
  href = '';
  children: Element[] = [];

  removeAttribute(name: string) {
    if (name === 'href') this.href = '';
  }

  replaceChildren() {
    this.children = [];
  }

  append(child: Element) {
    this.children.push(child);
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
    const created = new Element();
    elements.set(id, created);
    return created;
  }
  const document = {
    hidden: false,
    getElementById: element,
    createElement: () => new Element(),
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
