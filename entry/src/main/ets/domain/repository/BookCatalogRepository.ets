import { Book } from '../model/Book';
import { BookDetails } from '../model/BookDetails';
import { BookSearchPage } from '../model/BookSearchPage';

export interface BookCatalogRepository {
  search(keyword: string, page?: number): Promise<BookSearchPage>;
  getDetails(book: Book): Promise<BookDetails>;
  // Only the upstream recommendation endpoint may supply this list.
  getRecommended(): Promise<Book[]>;
  // 公开热门榜单，与账户个性化推荐分开获取和呈现。
  getPopular(): Promise<Book[]>;
}
