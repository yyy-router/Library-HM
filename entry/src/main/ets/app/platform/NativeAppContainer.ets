import { AppContainer } from '../AppContainer';
import { HarmonyHttpTransport } from '../../platform/network/HarmonyHttpTransport';
import { HarmonyApiHttpTransport } from '../../platform/network/HarmonyApiHttpTransport';
import { AssetSessionVault } from '../../platform/security/AssetSessionVault';
import { AppConfig } from '../../core/config/AppConfig';
import { HarmonyImageSourceEncoder } from '../../platform/network/HarmonyImageSourceEncoder';
import { common } from '@kit.AbilityKit';
import { HarmonyBookshelfDatabase } from '../../platform/storage/HarmonyBookshelfDatabase';
import { PersistentBookshelfRepository } from '../../data/local/PersistentBookshelfRepository';
import { HarmonyBookFileStore } from '../../platform/storage/HarmonyBookFileStore';
import { HarmonyReaderSettings } from '../../platform/storage/HarmonyReaderSettings';
import { HarmonyReaderKitSource } from '../../platform/reader/HarmonyReaderKitSource';
import { PersistentReadingTimeRepository } from '../../data/local/PersistentReadingTimeRepository';
import { ReadingTimeTracker } from '../../domain/service/ReadingTimeTracker';
import { HarmonyReadingClock } from '../../platform/time/HarmonyReadingClock';
import { HarmonyFileImporter } from '../../platform/storage/HarmonyFileImporter';

const bookshelfDatabase: HarmonyBookshelfDatabase = new HarmonyBookshelfDatabase();
const bookFiles: HarmonyBookFileStore = new HarmonyBookFileStore();
const readerSettings: HarmonyReaderSettings = new HarmonyReaderSettings();
const epubSource: HarmonyReaderKitSource = new HarmonyReaderKitSource();
const fileImporter: HarmonyFileImporter = new HarmonyFileImporter(bookFiles);

export function initializeNativeStorage(context: common.UIAbilityContext): void {
  bookshelfDatabase.initialize(context); bookFiles.initialize(context); readerSettings.initialize(context); epubSource.initialize(context);
  fileImporter.initialize(context);
}

export const appContainer: AppContainer = new AppContainer(new HarmonyHttpTransport(), AppConfig.API_BASE_URL,
  new AssetSessionVault(), new HarmonyImageSourceEncoder(), new PersistentBookshelfRepository(bookshelfDatabase), bookFiles, readerSettings, epubSource,
  new HarmonyApiHttpTransport(), new ReadingTimeTracker(new PersistentReadingTimeRepository(bookshelfDatabase), new HarmonyReadingClock()), fileImporter);

export function setReadingForeground(active: boolean): void { appContainer.readingTime.setForeground(active); }
