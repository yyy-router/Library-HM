// 书源身份独立于访问入口；仅明确登记的域名可归属同一个书源。
export class BookSourceIdentity {
  static readonly ZLIBRARY: string = 'zlibrary';
  static zlibraryOrigins(): string[] {
    return ['https://z-lib.by', 'https://z-library.ec', 'https://z-library.website',
      'https://z-lib.gd', 'https://z-lib.gl', 'https://article.sk'];
  }
  static normalize(origin: string): string { return origin.trim().replace(/\/+$/, '').toLowerCase(); }
  static forOrigin(origin: string): string {
    const normalized = BookSourceIdentity.normalize(origin);
    return BookSourceIdentity.zlibraryOrigins().includes(normalized) ? BookSourceIdentity.ZLIBRARY : `origin:${normalized}`;
  }
}
