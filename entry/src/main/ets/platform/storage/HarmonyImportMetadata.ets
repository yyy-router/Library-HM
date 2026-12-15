import { taskpool } from '@kit.ArkTS';
import { LocalBookFile } from '../../domain/model/LocalBookFile';
import { ImportedBookMetadata } from '../../domain/service/FileImporter';
import { readBookMetadata } from './HarmonyBookMetadata';

@Concurrent
async function metadataTask(path: string, format: string): Promise<ImportedBookMetadata> {
  return readBookMetadata(path, format);
}

export async function readImportedMetadata(file: LocalBookFile): Promise<ImportedBookMetadata> {
  try { return await taskpool.execute(new taskpool.Task(metadataTask, file.uri, file.format)) as ImportedBookMetadata; }
  catch { return { title: '', author: '', cover: '', aspectRatio: 0.75 }; }
}
