import { Book } from './Book';

export class BookSearchPage {
  readonly books: Book[];
  readonly page: number;
  readonly hasMore: boolean;

  constructor(books: Book[], page: number, hasMore: boolean) {
    this.books = books;
    this.page = page;
    this.hasMore = hasMore;
  }
}
