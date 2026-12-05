import { BookSourceIdentity } from './BookSourceIdentity';

export class RemoteBookSource {
  readonly sourceId: string;
  readonly origin: string;
  readonly id: string;
  readonly hash: string;
  readonly coverUrl: string;
  readonly extension: string;
  constructor(origin: string, id: string, hash: string, coverUrl: string = '', extension: string = '',
    sourceId: string = BookSourceIdentity.forOrigin(origin)) {
    this.sourceId = sourceId;
    this.origin = origin; this.id = id; this.hash = hash; this.coverUrl = coverUrl; this.extension = extension;
  }
  sameSource(other: RemoteBookSource): boolean {
    return this.sourceId === other.sourceId && BookSourceIdentity.forOrigin(this.origin) === this.sourceId &&
      BookSourceIdentity.forOrigin(other.origin) === other.sourceId;
  }
}
