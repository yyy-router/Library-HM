import { AccountSession } from '../../domain/model/AccountSession';
import { Book } from '../../domain/model/Book';
import { AccountRepository } from '../../domain/repository/AccountRepository';
import { BookCatalogRepository } from '../../domain/repository/BookCatalogRepository';
import { BookshelfRepository } from '../../domain/repository/BookshelfRepository';
import { AppError } from '../../core/error/AppError';

export enum RecommendationState {
  Loading, Unconfigured, Ready, Error
}

@Observed
export class HomeViewModel {
  keyword: string = '';
  email: string = '';
  password: string = '';
  results: Book[] = [];
  session: AccountSession | undefined = undefined;
  busy: boolean = false;
  searched: boolean = false;
  message: string = '';
  messageExpiresAt: number = 0;
  loginMessage: string = '';
  recommendations: Book[] = [];
  recommendationState: RecommendationState = RecommendationState.Loading;
  recommendationMessage: string = '';
  discoveryRevision: number = 0;
  searchResultRevision: number = 0;
  loadingMore: boolean = false;
  hasMoreResults: boolean = false;
  loadMoreMessage: string = '';
  loadMorePaused: boolean = false;
  collectedBookKeys: string[] = [];
  shelfReady: boolean = false;
  shelfLoading: boolean = false;
  shelfMessage: string = '';
  private shelfVersion: number = 0;
  private recommendationVersion: number = 0;
  private searchVersion: number = 0;
  private searching: boolean = false;
  private moreVersion: number = 0;
  private resultPage: number = 0;
  private resultKeyword: string = '';
  private resultAccountId: string = '';
  private readonly catalog: BookCatalogRepository;
  private readonly bookshelf: BookshelfRepository;
  private readonly account: AccountRepository;
  private readonly now: () => number;

  constructor(catalog: BookCatalogRepository, bookshelf: BookshelfRepository, account: AccountRepository,
    now: () => number = () => Date.now()) {
    this.catalog = catalog;
    this.bookshelf = bookshelf;
    this.account = account;
    this.now = now;
  }

  async loadSession(): Promise<void> {
    try {
      this.session = await this.account.getSession();
      await this.loadRecommendations();
    } catch (error) {
      if (error instanceof AppError && error.code === 'AUTH_REQUIRED') this.clearAccount();
      this.showMessage(error instanceof AppError ? error.message : '暂时无法读取账户状态。');
      await this.loadRecommendations();
    }
  }

  async loadRecommendations(): Promise<void> {
    const version = ++this.recommendationVersion;
    const personalized = this.session !== undefined;
    this.recommendations = [];
    this.discoveryRevision++;
    this.recommendationMessage = '';
    this.recommendationState = RecommendationState.Loading;
    try {
      const books = personalized ? await this.catalog.getRecommended() : await this.catalog.getPopular();
      if (version !== this.recommendationVersion) return;
      this.recommendations = books;
      this.recommendationState = RecommendationState.Ready;
      await this.refreshShelf();
    } catch (error) {
      if (version !== this.recommendationVersion) return;
      if (personalized && error instanceof AppError && error.code === 'AUTH_REQUIRED') {
        this.clearAccount(); this.showMessage(error.message); await this.loadRecommendations(); return;
      }
      this.recommendationState = error instanceof AppError && error.code === 'NOT_IMPLEMENTED' ?
        RecommendationState.Unconfigured : RecommendationState.Error;
      this.recommendationMessage = error instanceof AppError ? error.message : '获取书目失败，请稍后重试。';
    }
  }

  clearSearch(): void {
    this.searchVersion++;
    this.moreVersion++;
    this.loadingMore = false;
    this.hasMoreResults = false;
    this.loadMoreMessage = '';
    this.loadMorePaused = false;
    this.resultPage = 0;
    this.resultKeyword = '';
    this.resultAccountId = '';
    if (this.searching) {
      this.searching = false;
      this.busy = false;
    }
    this.keyword = '';
    this.results = [];
    this.searched = false;
    this.showMessage('');
  }

  clearLoginDraft(): void {
    this.email = '';
    this.password = '';
    this.loginMessage = '';
  }

  async search(): Promise<void> {
    if (this.busy) return;
    const version = ++this.searchVersion;
    const keyword = this.keyword.trim(), session = this.session;
    this.moreVersion++;
    this.loadingMore = false;
    this.loadMoreMessage = '';
    this.loadMorePaused = false;
    this.searching = true;
    this.busy = true;
    this.showMessage('');
    try {
      const result = await this.catalog.search(keyword, 1);
      if (version !== this.searchVersion || session !== this.session || this.keyword.trim() !== keyword) return;
      this.results = this.uniqueResults([], result.books);
      this.resultPage = result.page;
      this.resultKeyword = keyword;
      this.resultAccountId = this.session?.accountId ?? '';
      this.hasMoreResults = result.hasMore;
      this.searchResultRevision++;
      this.searched = true;
      await this.refreshShelf();
    } catch (error) {
      if (version === this.searchVersion && session === this.session && this.keyword.trim() === keyword) {
        if (error instanceof AppError && error.code === 'AUTH_REQUIRED') {
          this.clearAccount();
          this.showMessage(error.message);
          await this.loadRecommendations();
          return;
        }
        this.showMessage(error instanceof AppError ? error.message : '搜索失败，请稍后重试。');
      }
    } finally {
      if (version === this.searchVersion) {
        this.searching = false;
        this.busy = false;
      }
    }
  }

  async loadMore(retry: boolean = false): Promise<void> {
    if (!this.searched || !this.results.length || !this.hasMoreResults || this.busy || this.loadingMore ||
      (!retry && (this.loadMoreMessage.length > 0 || this.loadMorePaused)) ||
      this.keyword.trim() !== this.resultKeyword || (this.session?.accountId ?? '') !== this.resultAccountId) return;
    const version = this.searchVersion, task = ++this.moreVersion, session = this.session;
    const keyword = this.resultKeyword, page = this.resultPage + 1;
    this.loadingMore = true;
    this.loadMoreMessage = '';
    this.loadMorePaused = false;
    try {
      const result = await this.catalog.search(keyword, page);
      if (version !== this.searchVersion || task !== this.moreVersion || session !== this.session || this.keyword.trim() !== keyword) return;
      const books = this.uniqueResults(this.results, result.books);
      this.loadMorePaused = books.length === this.results.length && result.hasMore;
      this.results = books;
      this.resultPage = result.page;
      this.hasMoreResults = result.hasMore;
      await this.refreshShelf();
    } catch (error) {
      if (version !== this.searchVersion || task !== this.moreVersion || session !== this.session || this.keyword.trim() !== keyword) return;
      if (error instanceof AppError && error.code === 'AUTH_REQUIRED') {
        this.clearAccount(); this.showMessage(error.message); await this.loadRecommendations(); return;
      }
      this.loadMoreMessage = error instanceof AppError ? error.message : '加载失败，请重试。';
    } finally {
      if (version === this.searchVersion && task === this.moreVersion) this.loadingMore = false;
    }
  }

  private uniqueResults(existing: Book[], incoming: Book[]): Book[] {
    const key = (book: Book): string => book.source?.id ? `${book.source.origin}:${book.source.id}` : book.id;
    const seen = new Set(existing.map((book: Book) => key(book)));
    const books = existing.slice();
    for (const book of incoming) {
      const identity = key(book);
      if (!seen.has(identity)) { seen.add(identity); books.push(book); }
    }
    return books;
  }

  async signIn(): Promise<void> {
    if (this.busy) return;
    if (!this.email.trim() || !this.password) {
      this.loginMessage = '请填写邮箱和密码。';
      this.showMessage(this.loginMessage);
      return;
    }
    const password = this.password;
    this.password = '';
    this.busy = true;
    this.loginMessage = '';
    try {
      this.session = await this.account.signIn(this.email.trim(), password);
      this.clearSearch();
      this.showMessage('登录成功。', true);
      this.email = '';
      await this.loadRecommendations();
    } catch (error) {
      this.loginMessage = error instanceof Error ? error.message : '登录失败。';
      this.showMessage(this.loginMessage);
    } finally {
      this.busy = false;
    }
  }

  async signOut(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.account.signOut();
      this.clearAccount();
      this.clearLoginDraft();
      await this.loadRecommendations();
      this.showMessage('已退出登录。', true);
    } catch {
      this.showMessage('退出登录失败。');
    } finally {
      this.busy = false;
    }
  }

  async addToShelf(book: Book): Promise<void> {
    if (this.busy || this.isCollected(book)) return;
    this.busy = true;
    try {
      if (!this.shelfReady) await this.refreshShelf();
      if (!this.shelfReady || this.isCollected(book)) return;
      await this.bookshelf.addBook(book.asBookmark());
      // 使收藏完成前开始的旧查询失效，不让迟到结果恢复成“未收藏”。
      this.shelfVersion++;
      this.shelfLoading = false;
      this.collectedBookKeys = [...this.collectedBookKeys, book.collectionKey];
      this.showMessage('已收藏到书架，下载后即可阅读。', true);
    } catch (error) {
      this.showMessage(error instanceof AppError ? error.message : '加入书架失败。');
    } finally {
      this.busy = false;
    }
  }

  isCollected(book: Book): boolean { return this.collectedBookKeys.includes(book.collectionKey); }

  async refreshShelf(): Promise<void> {
    const version = ++this.shelfVersion;
    this.shelfLoading = true;
    this.shelfMessage = '';
    try {
      const books = await this.bookshelf.listBooks();
      if (version !== this.shelfVersion) return;
      this.collectedBookKeys = books.map((book: Book) => book.collectionKey);
      this.shelfReady = true;
      try {
        for (const candidate of [...this.recommendations, ...this.results]) {
          if (version !== this.shelfVersion) return;
          const original = books.find((item: Book) => item.collectionKey === candidate.collectionKey);
          if (original && original.fillMissingMetadata(candidate) !== original) await this.bookshelf.enrichBook(candidate);
        }
      } catch {
        if (version === this.shelfVersion) this.shelfMessage = '收藏信息更新失败，请重试。';
      }
    } catch {
      if (version !== this.shelfVersion) return;
      this.shelfReady = false;
      this.shelfMessage = '暂时无法读取本地收藏，请重试。';
    } finally {
      if (version === this.shelfVersion) this.shelfLoading = false;
    }
  }

  async handleAuthenticationRequired(): Promise<void> {
    this.clearAccount();
    this.showMessage('此操作需要登录，请先在首页登录。');
    await this.loadRecommendations();
  }

  expireMessage(expiresAt: number): void {
    if (expiresAt <= 0 || expiresAt !== this.messageExpiresAt || this.now() < expiresAt) return;
    this.showMessage('');
  }

  private showMessage(message: string, temporary: boolean = false): void {
    this.message = message;
    this.messageExpiresAt = temporary ? this.now() + 3000 : 0;
  }

  private clearAccount(): void {
    this.session = undefined;
    this.clearSearch();
    this.recommendationVersion++;
    this.recommendations = [];
    this.recommendationState = RecommendationState.Loading;
    this.recommendationMessage = '';
  }
}
