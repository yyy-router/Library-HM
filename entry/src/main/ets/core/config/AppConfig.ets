import { BookSourceIdentity } from '../../domain/model/BookSourceIdentity';

export class AppConfig {
  static readonly APP_NAME: string = 'Library-HM';
  static readonly API_BASE_URL: string = 'https://z-lib.by';
  static apiOrigins(): string[] { return BookSourceIdentity.zlibraryOrigins(); }
}
