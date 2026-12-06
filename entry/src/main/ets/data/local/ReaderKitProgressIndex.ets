class ContentNode {
  readonly tag: string;
  readonly path: string;
  readonly hidden: boolean;
  children: number = 0;
  constructor(tag: string, path: string, hidden: boolean) { this.tag = tag; this.path = path; this.hidden = hidden; }
}

class ContentSpan {
  readonly before: number;
  readonly length: number;
  readonly atomic: boolean;
  constructor(before: number, length: number, atomic: boolean) {
    this.before = before; this.length = length; this.atomic = atomic;
  }
}

// 仅用于进度估算；原生定位串仍原样保存和交还 SDK，不用百分比反推定位。
// 未识别的 Reader Kit DOM 编码或无法对应的内容，返回 undefined 而不猜测完成。
export class ReaderKitProgressIndex {
  private readonly spans: Map<string, ContentSpan> = new Map<string, ContentSpan>();
  private total: number = 0;
  static create(content: string): ReaderKitProgressIndex | undefined {
    if (content.length > 8 * 1024 * 1024) return undefined;
    const body = /<body\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/i.exec(content);
    if (!body) return undefined;
    // 始终使用原字符串的偏移；Unicode 转小写可能改变 UTF-16 长度。
    const closing = /<\/body\s*>/gi;
    let end = -1;
    let match: RegExpExecArray | null;
    while ((match = closing.exec(content)) !== null) end = match.index;
    if (end < body.index + body[0].length) return undefined;
    const index = new ReaderKitProgressIndex();
    return index.scan(content.slice(body.index + body[0].length, end)) ? index : undefined;
  }
  fraction(endDomPos: string): number | undefined {
    if (typeof endDomPos !== 'string' || endDomPos.length > 8192 || !this.total) return undefined;
    const match = /^(\d+(?:=\d+)*)#(\d+);@;0$/.exec(endDomPos);
    if (!match) return undefined;
    const span = this.spans.get(match[1]), offset = Number(match[2]);
    if (!span || !Number.isSafeInteger(offset) || offset < 0 || (span.atomic ? offset !== 0 : offset > span.length)) return undefined;
    // endDomPos 指向已展示的最后一个字符，图片等原子节点使用 #0。
    const reached = span.before + (span.atomic ? span.length : Math.min(span.length, offset + 1));
    return Math.max(0, Math.min(1, reached / this.total));
  }
  private add(path: string, length: number, atomic: boolean): void {
    if (length <= 0) return;
    this.spans.set(path, new ContentSpan(this.total, length, atomic)); this.total += length;
  }
  private textLength(text: string): number | undefined {
    let valid = true;
    const decoded = text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (_match: string, name: string): string => {
      const entities: Record<string, string> = { 'amp': '&', 'lt': '<', 'gt': '>', 'quot': '"', 'apos': "'", 'nbsp': '\u00a0' };
      if (entities[name.toLowerCase()] !== undefined) return entities[name.toLowerCase()];
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : /^#\d/.test(name) ? Number(name.slice(1)) : -1;
      if (!Number.isSafeInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) { valid = false; return ''; }
      return String.fromCodePoint(code);
    }).replace(/\r\n?/g, '\n');
    return valid ? decoded.length : undefined;
  }
  private hiddenAttributes(attributes: string): boolean {
    const pattern = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(attributes)) !== null) {
      const name = match[1].toLowerCase();
      if (name === 'hidden') return true;
      if (name === 'style' && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)(?:\s*!important)?\s*(?:;|$)/i.test(match[2] ?? match[3] ?? match[4] ?? '')) return true;
    }
    return false;
  }
  private scan(content: string): boolean {
    const stack: ContentNode[] = [new ContentNode('body', '', false)];
    let cursor = 0;
    while (cursor < content.length) {
      if (this.spans.size > 10000 || stack.length > 128) return false;
      const parent = stack[stack.length - 1];
      if (content.startsWith('<!--', cursor)) {
        const end = content.indexOf('-->', cursor + 4); if (end < 0) return false; cursor = end + 3; continue;
      }
      if (content[cursor] !== '<') {
        let end = content.indexOf('<', cursor); if (end < 0) end = content.length;
        const text = content.slice(cursor, end); cursor = end;
        const path = parent.path ? `${parent.path}=${parent.children++}` : `${parent.children++}`;
        if (!text.trim()) continue;
        if (!parent.hidden) {
          const length = this.textLength(text); if (length === undefined) return false;
          this.add(path, length, false);
        }
        continue;
      }
      let end = cursor + 1, quote = '';
      for (; end < content.length; end++) {
        const char = content[end];
        if (quote) { if (char === quote) quote = ''; }
        else if (char === '"' || char === "'") quote = char;
        else if (char === '>') break;
      }
      if (end >= content.length) return false;
      const markup = content.slice(cursor, end + 1); cursor = end + 1;
      const tagMatch = /^<\s*(\/?)\s*([\w:-]+)/.exec(markup); if (!tagMatch) return false;
      const tag = tagMatch[2].toLowerCase();
      if (tagMatch[1]) {
        if (stack.length <= 1 || tag !== parent.tag) return false;
        stack.pop(); continue;
      }
      const path = parent.path ? `${parent.path}=${parent.children++}` : `${parent.children++}`;
      const hidden = parent.hidden || ['script', 'style', 'head', 'title'].includes(tag) || this.hiddenAttributes(markup.slice(tagMatch[0].length, -1));
      const atomic = ['img', 'image', 'svg', 'video', 'audio', 'hr'].includes(tag);
      if (atomic && !hidden) this.add(path, 1, true);
      if (!/\/\s*>$/.test(markup) && !['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'].includes(tag)) {
        stack.push(new ContentNode(tag, path, hidden || atomic));
      }
    }
    return stack.length === 1 && this.total > 0;
  }
}
