export class EpubImportInfo {
  title: string = '';
  author: string = '';
  coverPath: string = '';
}

class MetadataElement {
  readonly qualifiedName: string;
  readonly name: string;
  readonly attributes: Map<string, string> = new Map<string, string>();
  readonly content: (MetadataElement | string)[] = [];

  constructor(qualifiedName: string) {
    this.qualifiedName = qualifiedName;
    this.name = qualifiedName.slice(qualifiedName.lastIndexOf(':') + 1);
  }

  child(name: string): MetadataElement | undefined {
    for (const part of this.content) {
      if (part instanceof MetadataElement && part.name === name) return part;
    }
    return undefined;
  }

  attribute(name: string): string { return this.attributes.get(name) ?? ''; }

  text(): string {
    const parts: string[] = [];
    this.collectText(parts);
    return parts.join('').replace(/\s+/g, ' ').trim().slice(0, 512);
  }

  private collectText(parts: string[]): void {
    for (const part of this.content) {
      if (typeof part === 'string') parts.push(part);
      else part.collectText(parts);
    }
  }
}

// 只读取有界的 container / OPF 元数据，不解析正文或外部实体。
export class EpubImportMetadata {
  static packagePath(container: string): string {
    const root = EpubImportMetadata.readXml(container);
    const rootfiles = root.child('rootfiles') ?? root;
    return EpubImportMetadata.resolve('', rootfiles.child('rootfile')?.attribute('full-path') ?? '');
  }

  static parse(opf: string, packagePath: string): EpubImportInfo {
    const result = new EpubImportInfo();
    const root = EpubImportMetadata.readXml(opf);
    const metadata = root.child('metadata');
    result.title = metadata?.child('title')?.text() ?? '';
    result.author = metadata?.child('creator')?.text() ?? '';
    let coverId = '';
    for (const part of metadata?.content ?? []) {
      if (part instanceof MetadataElement && part.name === 'meta' && part.attribute('name') === 'cover') {
        coverId = part.attribute('content');
      }
    }
    let epub3Cover: MetadataElement | undefined;
    let epub2Cover: MetadataElement | undefined;
    for (const part of root.child('manifest')?.content ?? []) {
      if (!(part instanceof MetadataElement) || part.name !== 'item') continue;
      if (part.attribute('properties').split(/\s+/).includes('cover-image')) {
        epub3Cover = part;
        break;
      }
      if (!epub2Cover && coverId && part.attribute('id') === coverId) epub2Cover = part;
    }
    const cover = epub3Cover ?? epub2Cover;
    if (cover && ['image/jpeg', 'image/png', 'image/webp'].includes(cover.attribute('media-type'))) {
      result.coverPath = EpubImportMetadata.resolve(packagePath, cover.attribute('href'));
    }
    return result;
  }

  static resolve(base: string, href: string): string {
    try {
      const value = decodeURIComponent(href.split('#')[0]);
      if (!value || value.startsWith('/') || /[:\\\u0000-\u001f?]/.test(value)) return '';
      const parts = base ? base.split('/').slice(0, -1) : [];
      for (const part of value.split('/')) {
        if (part === '..') { if (!parts.length) return ''; parts.pop(); }
        else if (part && part !== '.') parts.push(part);
      }
      return parts.join('/');
    } catch { return ''; }
  }

  // 锚定当前游标读取标签和属性。遇到不完整的标记立即停止，不从后续字符重新扫描。
  private static readXml(xml: string): MetadataElement {
    if (xml.length > 512 * 1024) throw new Error('Unsupported metadata');
    const stack: MetadataElement[] = [];
    const name = /[^\s<>\/='"!?]+/y;
    const attribute = /[ \t\r\n]+([^\s<>\/='"!?]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"<]*)"|'([^'<]*)')/y;
    const tagEnd = /[ \t\r\n]*(\/?)>/y;
    let root: MetadataElement | undefined;
    let cursor = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
    while (cursor < xml.length) {
      const parent = stack.length > 0 ? stack[stack.length - 1] : undefined;
      if (xml[cursor] !== '<') {
        const next = xml.indexOf('<', cursor);
        const end = next < 0 ? xml.length : next;
        const value = xml.slice(cursor, end);
        if (parent) parent.content.push(EpubImportMetadata.entities(value));
        else if (value.trim()) throw new Error('Invalid metadata XML');
        cursor = end;
        continue;
      }
      if (xml.startsWith('<!--', cursor) || xml.startsWith('<?', cursor) || xml.startsWith('<![CDATA[', cursor)) {
        const cdata = xml.startsWith('<![CDATA[', cursor);
        const comment = xml.startsWith('<!--', cursor);
        const delimiter = cdata ? ']]>' : comment ? '-->' : '?>';
        const start = cursor + (cdata ? 9 : comment ? 4 : 2);
        const end = xml.indexOf(delimiter, start);
        if (end < 0) throw new Error('Invalid metadata XML');
        if (cdata) {
          if (!parent) throw new Error('Invalid metadata XML');
          parent.content.push(xml.slice(start, end));
        }
        cursor = end + delimiter.length;
        continue;
      }

      // DTD 和其他声明不会进入标签解析，也没有任何外部资源解析路径。
      if (xml.startsWith('<!', cursor)) throw new Error('Unsupported metadata');
      const closing = xml.startsWith('</', cursor);
      name.lastIndex = cursor + (closing ? 2 : 1);
      const qualifiedName = name.exec(xml)?.[0];
      if (!qualifiedName) throw new Error('Invalid metadata XML');
      cursor = name.lastIndex;
      if (closing) {
        tagEnd.lastIndex = cursor;
        if (parent?.qualifiedName !== qualifiedName || tagEnd.exec(xml)?.[1] !== '') throw new Error('Invalid metadata XML');
        stack.pop();
        cursor = tagEnd.lastIndex;
        continue;
      }
      if (stack.length >= 64 || (!parent && root)) throw new Error('Invalid metadata XML');
      const element = new MetadataElement(qualifiedName);
      attribute.lastIndex = cursor;
      let match = attribute.exec(xml);
      while (match) {
        if (element.attributes.has(match[1])) throw new Error('Invalid metadata XML');
        element.attributes.set(match[1], EpubImportMetadata.entities(match[2] ?? match[3] ?? ''));
        cursor = attribute.lastIndex;
        match = attribute.exec(xml);
      }
      tagEnd.lastIndex = cursor;
      const end = tagEnd.exec(xml);
      if (!end) throw new Error('Invalid metadata XML');
      if (parent) parent.content.push(element);
      else root = element;
      if (!end[1]) stack.push(element);
      cursor = tagEnd.lastIndex;
    }
    if (!root || stack.length) throw new Error('Invalid metadata XML');
    return root;
  }
  private static entities(value: string): string {
    return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_match: string, entity: string): string => {
      if (entity[0] === '#') {
        const point = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
      }
      return entity === 'amp' ? '&' : entity === 'lt' ? '<' : entity === 'gt' ? '>' : entity === 'quot' ? '"' : "'";
    });
  }
}
