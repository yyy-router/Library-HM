export class EpubImportInfo {
  title: string = '';
  author: string = '';
  coverPath: string = '';
}

// 只读取有界的 container / OPF 元数据，不解析正文或外部实体。
export class EpubImportMetadata {
  static packagePath(container: string): string {
    EpubImportMetadata.check(container);
    const tag = EpubImportMetadata.tags(container, 'rootfile')[0] ?? '';
    return EpubImportMetadata.resolve('', EpubImportMetadata.attribute(tag, 'full-path'));
  }

  static parse(opf: string, packagePath: string): EpubImportInfo {
    EpubImportMetadata.check(opf);
    const result = new EpubImportInfo();
    const metadata = /<(?:[\w.-]+:)?metadata\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?metadata\s*>/i.exec(opf)?.[1] ?? '';
    result.title = EpubImportMetadata.text(metadata, 'title').slice(0, 512);
    result.author = EpubImportMetadata.text(metadata, 'creator').slice(0, 512);
    let coverId = '';
    for (const tag of EpubImportMetadata.tags(metadata, 'meta')) {
      if (EpubImportMetadata.attribute(tag, 'name') === 'cover') coverId = EpubImportMetadata.attribute(tag, 'content');
    }
    const manifest = /<(?:[\w.-]+:)?manifest\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?manifest\s*>/i.exec(opf)?.[1] ?? '';
    const items = EpubImportMetadata.tags(manifest, 'item');
    const cover = items.find((tag: string) => EpubImportMetadata.attribute(tag, 'properties').split(/\s+/).includes('cover-image')) ??
      items.find((tag: string) => !!coverId && EpubImportMetadata.attribute(tag, 'id') === coverId);
    if (cover && ['image/jpeg', 'image/png', 'image/webp'].includes(EpubImportMetadata.attribute(cover, 'media-type'))) {
      result.coverPath = EpubImportMetadata.resolve(packagePath, EpubImportMetadata.attribute(cover, 'href'));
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

  private static check(xml: string): void {
    if (xml.length > 512 * 1024 || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('Unsupported metadata');
  }
  private static tags(xml: string, name: string): string[] {
    const clean = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
    return clean.match(new RegExp('<(?:[\\w.-]+:)?' + name + '\\b(?:[^\"\'<>]|\"[^\"]*\"|\'[^\']*\')*>', 'gi')) ?? [];
  }
  private static attribute(tag: string, name: string): string {
    const pattern = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(tag)) !== null) {
      if (match[1] === name) return EpubImportMetadata.entities(match[2] ?? match[3] ?? '');
    }
    return '';
  }
  private static text(xml: string, name: string): string {
    const clean = xml.replace(/<!--[\s\S]*?-->/g, '');
    const content = new RegExp('<(?:[\\w.-]+:)?' + name + '\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?' + name + '\\s*>', 'i').exec(clean)?.[1] ?? '';
    const fragments = content.match(/<!\[CDATA\[[\s\S]*?\]\]>|[^<]+|<[^>]*>/g) ?? [];
    return fragments.map((fragment: string) => fragment.startsWith('<![CDATA[') ? fragment.slice(9, -3) :
      fragment.startsWith('<') ? '' : EpubImportMetadata.entities(fragment)).join('').replace(/\s+/g, ' ').trim();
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
