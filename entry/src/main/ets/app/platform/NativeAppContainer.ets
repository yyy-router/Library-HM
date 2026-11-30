import { AppContainer } from '../AppContainer';
import { HarmonyHttpTransport } from '../../platform/network/HarmonyHttpTransport';
import { AssetSessionVault } from '../../platform/security/AssetSessionVault';
import { AppConfig } from '../../core/config/AppConfig';
import { HarmonyImageSourceEncoder } from '../../platform/network/HarmonyImageSourceEncoder';
import { common } from '@kit.AbilityKit';
import { HarmonyBookshelfDatabase } from '../../platform/storage/HarmonyBookshelfDatabase';
import { PersistentBookshelfRepository } from '../../data/local/PersistentBookshelfRepository';
import { HarmonyBookFileStore } from '../../platform/storage/HarmonyBookFileStore';

const bookshelfDatabase: HarmonyBookshelfDatabase = new HarmonyBookshelfDatabase();
const bookFiles: HarmonyBookFileStore = new HarmonyBookFileStore();

export function initializeNativeStorage(context: common.Context): void { bookshelfDatabase.initialize(context); bookFiles.initialize(context); }

export const appContainer: AppContainer = new AppContainer(new HarmonyHttpTransport(), AppConfig.API_BASE_URL,
  new AssetSessionVault(), new HarmonyImageSourceEncoder(), new PersistentBookshelfRepository(bookshelfDatabase), bookFiles);
