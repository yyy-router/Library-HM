import { AppConfig } from '../core/config/AppConfig';
import { HttpClient } from '../core/network/HttpClient';
import { HttpConfig, HttpTransport, UnconfiguredHttpTransport } from '../core/network/HttpTypes';
import { MemoryBookshelfRepository } from '../data/local/MemoryBookshelfRepository';
import { UnavailableFileImporter } from '../data/local/UnavailableFileImporter';
import { EapiAccountRepository } from '../data/remote/EapiAccountRepository';
import { EapiBookCatalogRepository } from '../data/remote/EapiBookCatalogRepository';
import { EapiClient } from '../data/remote/EapiClient';
import { EapiEndpointPool } from '../data/remote/EapiEndpointPool';
import { BookSourceIdentity } from '../domain/model/BookSourceIdentity';
import { EapiSessionStore } from '../data/remote/EapiSessionStore';
import { MemorySessionVault, SessionVault } from '../core/security/SessionVault';
import { AccountRepository } from '../domain/repository/AccountRepository';
import { BookCatalogRepository } from '../domain/repository/BookCatalogRepository';
import { BookshelfRepository } from '../domain/repository/BookshelfRepository';
import { FileImporter } from '../domain/service/FileImporter';
import { BookDownloader } from '../domain/service/BookDownloader';
import { UnavailableBookDownloader } from '../data/local/UnavailableBookDownloader';
import { CoverImageRepository, ImageSourceEncoder } from '../domain/service/CoverImageRepository';
import { HttpCoverImageRepository } from '../data/remote/HttpCoverImageRepository';
import { BookFileStore } from '../domain/service/BookFileStore';
import { EapiBookDownloader } from '../data/remote/EapiBookDownloader';
import { ReaderSettingsRepository } from '../domain/repository/ReaderSettingsRepository';
import { MemoryReaderSettings } from '../data/local/MemoryReaderSettings';
import { EpubSource } from '../domain/service/EpubReader';
import { ReadingTimeTracker } from '../domain/service/ReadingTimeTracker';
import { MemoryReadingTimeRepository } from '../data/local/MemoryReadingTimeRepository';

// 应用级装配入口：后续只在这里替换真实网络、文件与持久化实现。
export class AppContainer {
  readonly apiPool: EapiEndpointPool;
  get http(): HttpClient { return this.apiPool.current; }
  readonly api: EapiClient;
  readonly catalog: BookCatalogRepository;
  readonly bookshelf: BookshelfRepository;
  readonly account: AccountRepository;
  readonly importer: FileImporter;
  readonly downloader: BookDownloader;
  readonly covers: CoverImageRepository | undefined;
  readonly files: BookFileStore | undefined;
  readonly readerSettings: ReaderSettingsRepository;
  readonly epub: EpubSource | undefined;
  readonly readingTime: ReadingTimeTracker;

  constructor(transport: HttpTransport = new UnconfiguredHttpTransport(), baseUrl: string = AppConfig.API_BASE_URL,
    vault: SessionVault = new MemorySessionVault(), imageEncoder?: ImageSourceEncoder,
    bookshelf: BookshelfRepository = new MemoryBookshelfRepository(), files?: BookFileStore,
    readerSettings: ReaderSettingsRepository = new MemoryReaderSettings(), epub?: EpubSource, apiTransport?: HttpTransport,
    readingTime: ReadingTimeTracker = new ReadingTimeTracker(new MemoryReadingTimeRepository()), importer?: FileImporter) {
    const origin = BookSourceIdentity.normalize(baseUrl);
    const origins = BookSourceIdentity.forOrigin(origin) === BookSourceIdentity.ZLIBRARY ?
      [origin, ...AppConfig.apiOrigins().filter((candidate: string) => candidate !== origin)] : [origin];
    this.apiPool = new EapiEndpointPool(apiTransport ?? transport, origins);
    this.api = new EapiClient(this.apiPool, new EapiSessionStore(vault, this.apiPool.sourceId));
    this.catalog = new EapiBookCatalogRepository(this.api);
    this.bookshelf = bookshelf;
    this.account = new EapiAccountRepository(this.api);
    this.importer = importer ?? new UnavailableFileImporter();
    this.files = files;
    this.readerSettings = readerSettings;
    this.epub = epub;
    this.readingTime = readingTime;
    const fileConfig = new HttpConfig();
    fileConfig.headers = { 'accept': 'application/pdf,application/epub+zip,application/octet-stream', 'accept-encoding': 'identity' };
    this.downloader = files ? new EapiBookDownloader(this.api, new HttpClient(transport, fileConfig), files) : new UnavailableBookDownloader();
    const imageConfig = new HttpConfig();
    imageConfig.headers = { 'accept': 'image/jpeg,image/png,image/webp' };
    imageConfig.maxResponseBytes = 1024 * 1024;
    // 独立配置，封面域名不会收到 API 凭证或 Cookie。
    this.covers = imageEncoder ? new HttpCoverImageRepository(new HttpClient(transport, imageConfig), imageEncoder) : undefined;
  }
}
